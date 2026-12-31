namespace Zilux2.Audio;

/// <summary>
/// 原生输出的抖动缓冲读端。写端和 AirPlay 监听共用环形存储，但原生输出没有远端同步约束。
/// 在渲染器的队列锁内调用，所有水位都按设备采样率计，读音频时不分配内存。
/// </summary>
internal sealed class NativePlayout
{
    private readonly int _rate;
    private readonly int _initial;
    private readonly int _maxTarget;
    private readonly int _fade;
    private int _target;
    private int _overTarget;
    private int _fadeIn;
    private bool _playing;
    private bool _rebuffering;

    internal NativePlayout(int rate, int initialFrames)
    {
        _rate = rate;
        _initial = initialFrames;
        _maxTarget = Math.Max(initialFrames, rate * 360 / 1000);
        _fade = Math.Max(2, rate / 200);
        Reset();
    }

    internal int TargetFrames => _target;
    internal int Missing { get; private set; }
    internal int Skipped { get; private set; }

    internal void Reset()
    {
        _target = _initial;
        _overTarget = 0;
        _fadeIn = 0;
        _playing = _rebuffering = false;
    }

    // 环满时写端已经移动读指针，下一段样本需要平滑进入。
    internal void Discontinuity() => _fadeIn = 0;

    internal void Read(ReadOnlySpan<float> ring, ref int read, ref int count, Span<float> output)
    {
        int frames = output.Length / 2;
        int capacity = ring.Length / 2;
        Missing = Skipped = 0;
        if (!_playing)
        {
            if (count < _target)
            {
                output.Clear();
                if (_rebuffering) Missing = frames;
                return;
            }
            _playing = true;
            _rebuffering = false;
            _fadeIn = 0;
        }

        // 送流或设备线程晚到后，整批补包可以作为后续的缓冲。水位持续偏高时
        // 吸收至 360ms，留出分包抖动余量。只有超出上限才交叉混合到新位置。
        int queued = count - frames;
        _overTarget = queued > _target + _rate / 10 ? _overTarget + frames : 0;
        if (queued > _maxTarget + _rate / 3 || _overTarget >= _rate / 6)
        {
            _target = Math.Min(_maxTarget, queued);
            if (queued > _target + _rate / 10) Skipped = queued - _target;
            _overTarget = 0;
        }

        int take = Math.Min(frames, count - Skipped);
        int remaining = count - Skipped - take;
        // 只有真正没凑够这一块（写了静音）才算欠载。环内帧数恰好等于本次要取的帧数时
        // （remaining == 0 但 take == frames）并没有缺帧，不该进入重预充：下一块要么接上，
        // 要么由下一次读取按真正的缺口走欠载分支。
        bool drain = take < frames;
        int blend = Math.Min(take, _fade);
        bool crossfade = Skipped != 0 && _fadeIn >= _fade;
        for (int i = 0; i < take; i++)
        {
            int pos = ((read + i + Skipped) % capacity) * 2;
            float left = ring[pos], right = ring[pos + 1];
            if (crossfade && i < blend)
            {
                int old = ((read + i) % capacity) * 2;
                float mix = Ramp(i, blend);
                left = ring[old] + (left - ring[old]) * mix;
                right = ring[old + 1] + (right - ring[old + 1]) * mix;
            }
            float gain = _fadeIn < _fade ? Ramp(_fadeIn++, _fade) : 1f;
            // 淡出可能跨设备块。即使最后只剩一个采样，也从前一块开始平滑降至零。
            int tail = remaining + take - i;
            if (tail <= _fade)
            {
                gain = Math.Min(gain, Ramp(tail - 1, _fade));
                _fadeIn = Math.Min(_fadeIn, tail);
            }
            output[2*i] = left * gain;
            output[2*i + 1] = right * gain;
        }

        read = (read + take + Skipped) % capacity;
        count = remaining;
        if (drain)
        {
            output[(take*2)..].Clear();
            Missing = frames - take;
            _playing = false;
            _rebuffering = true;
            _overTarget = 0;
            // 真正耗尽后再提高预充量。随后零散到达的包不单独启停。
            _target = Math.Min(_maxTarget, _target + _rate / 20);
        }
    }

    private static float Ramp(int index, int length)
    {
        float t = index / (float)Math.Max(1, length - 1);
        return t*t*(3 - 2*t);
    }
}
