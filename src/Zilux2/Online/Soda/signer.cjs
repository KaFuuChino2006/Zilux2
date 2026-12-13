'use strict'
// 汽水音乐（SodaMusic）签名侧车。
//
// 用法：node signer.js <bdms.node 绝对路径> <deviceId> [device.node 绝对路径]
// 协议：stdin 每行一个 JSON 请求，stdout 每行一个 JSON 响应（不写任何日志到 stdout）。
//   请求  {"id":1,"url":"https://api.qishui.com/...","headers":[["user-agent","LunaPC/3.9.0(unknown)"],...]}
//   响应  {"id":1,"ok":true,"sign":{"X-Helios":"...","X-Medusa":"..."}}
//         {"id":1,"ok":false,"error":"..."}
//   请求  {"id":2,"cmd":"spade","value":"<encrypt_info.spade_a>"}
//   响应  {"id":2,"ok":true,"key":"<32 位十六进制 AES-128 密钥>"}
//
// 背景（_qishui/docs/probe-findings.md）：X-Helios / X-Medusa 与 URL 和头绑定、不可重放，
// 必须逐请求签名；bdms.node 自带密钥材料，匿名（未登录）也可签。
// 音频是 CENC-AES-CTR 加密的，spade_a 要用同目录 device.node 的 decodeSpade 解出 AES 密钥
// （客户端把结果当 demuxer 的 decryption_key，见 main/assets/player-B5NzhfEd.js 的 setDemuxerArg）。

const path = require('path')
const readline = require('readline')

const bdmsPath = process.argv[2]
const deviceId = process.argv[3] || '7000000000000000001'
// 3.9.0 把两个原生模块放在同一个 app.asar.unpacked 目录，默认按 bdms.node 的邻居找。
const deviceNodePath = process.argv[4] || path.join(path.dirname(String(bdmsPath || '')), 'device.node')

let bdms = null
let initError = ''
let device = null
let deviceError = ''

function load() {
  try {
    bdms = require(bdmsPath)
    bdms.init({ deviceId: String(deviceId) })
    return true
  } catch (e) {
    initError = String((e && e.stack) || e)
    bdms = null
    return false
  }
}

// 头按 "key\r\nvalue" 拼行交给原生签名器，返回成对的结果。
function sign(url, headerPairs) {
  const lines = headerPairs.map(([k, v]) => `${k}\r\n${v}`).join('\r\n')
  const out = String(bdms.generateHttpSignatureHeaders(url, lines)).split('\r\n').filter((t) => t.trim())
  const pairs = {}
  for (let i = 0; i + 1 < out.length; i += 2) pairs[out[i]] = out[i + 1]
  return pairs
}

function loadDevice() {
  if (device) return true
  try {
    device = require(deviceNodePath)
    return true
  } catch (e) {
    deviceError = String((e && e.message) || e)
    device = null
    return false
  }
}

function handle(req) {
  if (!req || typeof req !== 'object') return { ok: false, error: 'bad-request' }
  if (req.cmd === 'ping') return { ok: true, ready: bdms !== null, error: initError }
  if (req.cmd === 'spade') {
    if (!loadDevice()) return { ok: false, error: `device init failed: ${deviceError} (${deviceNodePath})` }
    if (typeof device.decodeSpade !== 'function') return { ok: false, error: 'decodeSpade missing' }
    try {
      return { ok: true, key: String(device.decodeSpade(String(req.value || ''))) }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  }
  if (!bdms && !load()) return { ok: false, error: `bdms init failed: ${initError}` }
  try {
    const headers = Array.isArray(req.headers) ? req.headers : []
    return { ok: true, sign: sign(String(req.url), headers) }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const text = line.trim()
  if (!text) return
  let req = null
  try {
    req = JSON.parse(text)
  } catch (e) {
    process.stdout.write(JSON.stringify({ id: null, ok: false, error: 'bad-json' }) + '\n')
    return
  }
  const result = handle(req)
  result.id = req && req.id !== undefined ? req.id : null
  process.stdout.write(JSON.stringify(result) + '\n')
})

rl.on('close', () => process.exit(0))
