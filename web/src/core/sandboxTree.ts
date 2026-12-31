/**
 * 沙箱插件声明式界面树。
 *
 * 沙箱 iframe（sandbox="allow-scripts"，无同源权限）里的第三方插件不能直接接触宿主 DOM，
 * 只能把「标签 + 白名单属性 + 事件处理器编号 + 文本」组成的界面树发给父页面。
 * 本模块是父页面唯一的渲染入口：只创建白名单标签、只接受白名单属性、绝不写入 innerHTML，
 * 事件只回调 iframe 内注册过的处理器编号。
 */

export interface SandboxUiElement {
  tag: string;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  /** 事件名 → iframe 内处理器编号（父页面不可伪造回调）。 */
  on?: Record<string, number>;
  children?: SandboxUiNode[];
}

export type SandboxUiNode =
  | string | number | boolean | null | undefined
  | SandboxUiElement
  | SandboxUiNode[];

export interface SandboxUiEventPayload {
  type: 'click' | 'change' | 'input' | 'keydown';
  value?: string;
  checked?: boolean;
  key?: string;
}

const ALLOWED_TAGS = new Set([
  'div', 'span', 'p', 'b', 'strong', 'em', 'i', 'small', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'button', 'input', 'label', 'img', 'pre', 'code',
]);

const COMMON_ATTRS = new Set(['class', 'title', 'role', 'aria-label', 'aria-hidden', 'aria-live', 'aria-pressed', 'aria-checked']);
const TAG_ATTRS: Record<string, Set<string>> = {
  input: new Set(['type', 'value', 'placeholder', 'checked', 'disabled', 'min', 'max', 'step']),
  button: new Set(['disabled']),
  img: new Set(['src', 'alt', 'width', 'height']),
  label: new Set(['for']),
};
const ALLOWED_EVENTS = new Set(['click', 'change', 'input', 'keydown']);
const ALLOWED_ROLES = new Set(['status', 'alert', 'group', 'switch', 'button', 'img', 'list', 'listitem', 'note', 'radiogroup']);
const MAX_NODES = 4000;
const MAX_DEPTH = 32;
const CLASS_TOKEN = /^zp-[a-z0-9_-]+$/i;
const DATA_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const REMOTE_IMAGE = /^https:\/\/[^\s"'<>]+$/i;

/** 校验并安全渲染沙箱界面树到容器（先清空原内容）。返回渲染出的节点数量。 */
export function renderSandboxTree(
  container: HTMLElement,
  node: unknown,
  onEvent: (handlerId: number, payload: SandboxUiEventPayload) => void,
): number {
  let rendered = 0;
  const doc = container.ownerDocument;
  const fragment = doc.createDocumentFragment();

  const safeClass = (raw: unknown): string => {
    if (typeof raw !== 'string') return '';
    return raw.split(/\s+/).filter((token) => CLASS_TOKEN.test(token)).slice(0, 12).join(' ');
  };

  const appendText = (parent: Node, value: string): void => {
    if (!value) return;
    parent.appendChild(doc.createTextNode(value));
  };

  const build = (raw: unknown, parent: Node, depth: number): void => {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return;
    if (typeof raw === 'string' || typeof raw === 'number') {
      rendered += 1;
      appendText(parent, String(raw).slice(0, 20000));
      return;
    }
    if (depth > MAX_DEPTH) throw new Error('沙箱界面树嵌套层数超过上限');
    if (Array.isArray(raw)) {
      for (const child of raw) build(child, parent, depth + 1);
      return;
    }
    if (typeof raw !== 'object') return;
    const spec = raw as SandboxUiElement;
    if (typeof spec.tag !== 'string') return;
    const tag = spec.tag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      console.warn('[plugin-sandbox] 已忽略不在白名单内的界面标签', tag);
      return;
    }
    rendered += 1;
    if (rendered > MAX_NODES) throw new Error('沙箱界面树节点数量超过上限');
    const element = doc.createElement(tag);
    if (tag === 'img') {
      element.setAttribute('draggable', 'false');
      element.setAttribute('referrerpolicy', 'no-referrer');
    }
    const attrs = spec.attrs && typeof spec.attrs === 'object' ? spec.attrs : {};
    for (const [rawKey, rawValue] of Object.entries(attrs)) {
      if (rawValue === null || rawValue === undefined || rawValue === false) continue;
      const key = rawKey.toLowerCase();
      if (key.startsWith('on') || !(COMMON_ATTRS.has(key) || TAG_ATTRS[tag]?.has(key))) continue;
      if (typeof rawValue === 'function' || typeof rawValue === 'object') continue;
      const value = typeof rawValue === 'boolean' ? '' : String(rawValue);
      switch (key) {
        case 'class': {
          const cls = safeClass(rawValue);
          if (cls) element.setAttribute('class', cls);
          break;
        }
        case 'title':
          element.setAttribute('title', value.slice(0, 240));
          break;
        case 'role': {
          const role = value.toLowerCase();
          if (ALLOWED_ROLES.has(role)) element.setAttribute('role', role);
          break;
        }
        case 'aria-label':
          element.setAttribute('aria-label', value.slice(0, 200));
          break;
        case 'aria-hidden':
          if (rawValue === true || rawValue === 'true') element.setAttribute('aria-hidden', 'true');
          break;
        case 'aria-live': {
          const live = value.toLowerCase();
          if (live === 'off' || live === 'polite' || live === 'assertive') element.setAttribute('aria-live', live);
          break;
        }
        case 'aria-pressed':
        case 'aria-checked':
          element.setAttribute(key, rawValue === true || rawValue === 'true' ? 'true' : 'false');
          break;
        case 'type': {
          if (tag === 'input') {
            const type = value.toLowerCase();
            if (['text', 'search', 'checkbox', 'radio', 'button'].includes(type)) {
              if (type === 'button') element.setAttribute('type', 'button');
              else element.setAttribute('type', type);
            }
          }
          break;
        }
        case 'value':
          if (tag === 'input') element.setAttribute('value', value.slice(0, 4000));
          break;
        case 'placeholder':
          if (tag === 'input') element.setAttribute('placeholder', value.slice(0, 200));
          break;
        case 'checked':
        case 'disabled':
          if (rawValue === true || rawValue === 'true') {
            if (key === 'checked') element.setAttribute('checked', '');
            else element.setAttribute('disabled', '');
          }
          break;
        case 'min':
        case 'max':
        case 'step':
          if (tag === 'input' && /^-?\d+(\.\d+)?$/.test(value) && value.length <= 24) element.setAttribute(key, value);
          break;
        case 'alt':
          if (tag === 'img') element.setAttribute('alt', value.slice(0, 240));
          break;
        case 'src':
          if (tag === 'img') {
            const src = value.trim();
            if ((DATA_IMAGE.test(src) && src.length <= 2_000_000) || (REMOTE_IMAGE.test(src) && src.length <= 2000)) {
              element.setAttribute('src', src);
            }
          }
          break;
        case 'width':
        case 'height':
          if (tag === 'img' && /^\d{1,4}$/.test(value)) element.setAttribute(key, value);
          break;
        default:
          break;
      }
    }
    if (tag === 'button') element.setAttribute('type', 'button');
    const events = spec.on && typeof spec.on === 'object' ? spec.on : {};
    for (const [eventNameRaw, handlerId] of Object.entries(events)) {
      const eventName = eventNameRaw.toLowerCase();
      if (!ALLOWED_EVENTS.has(eventName)) continue;
      if (typeof handlerId !== 'number' || !Number.isFinite(handlerId) || handlerId <= 0) continue;
      if (eventName === 'keydown') {
        element.addEventListener('keydown', (event) => {
          const key = (event as KeyboardEvent).key;
          if (key !== 'Enter' && key !== 'Escape') return;
          onEvent(handlerId, { type: 'keydown', key });
        });
        continue;
      }
      if (eventName === 'click') {
        element.addEventListener('click', (event) => {
          event.preventDefault();
          if ((element as HTMLButtonElement).disabled) return;
          onEvent(handlerId, { type: 'click' });
        });
        continue;
      }
      element.addEventListener(eventName, () => {
        const input = element as HTMLInputElement;
        if (tag === 'input' && (input.type === 'checkbox' || input.type === 'radio')) {
          onEvent(handlerId, { type: eventName as 'change' | 'input', checked: input.checked, value: input.value });
        } else if (tag === 'input') {
          onEvent(handlerId, { type: eventName as 'change' | 'input', value: input.value });
        } else {
          onEvent(handlerId, { type: eventName as 'change' | 'input' });
        }
      });
    }
    for (const child of Array.isArray(spec.children) ? spec.children : []) build(child, element, depth + 1);
    parent.appendChild(element);
  };

  try {
    build(node, fragment, 0);
  } catch (error) {
    fragment.textContent = '';
    const message = doc.createElement('div');
    message.className = 'zp-error';
    message.textContent = error instanceof Error ? error.message : '插件界面渲染失败';
    fragment.appendChild(message);
    rendered = 1;
  }
  container.replaceChildren(fragment);
  return rendered;
}
