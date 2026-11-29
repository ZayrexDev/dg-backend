const base = {A: 0, B: 0};
const temporary = {};
let pulse;
const bounded = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
const validFrames = frames => Array.isArray(frames) && frames.length > 0 &&
    frames.every(frame => typeof frame === 'string' && /^[0-9a-fA-F]{16}$/.test(frame));

const pulses = [
    'EXTRUSTION',
    'BUBBLE',
    'RHYTHM',
    'AIR_WAVES',
    'DANCE',
    'CLIMB',
    'SHADE',
    'PULSE',
    'BREATHING',
    'TIDE',
    'PULSATING',
    'QUICK_RUB',
    'GRADUALRUB',
    'HEARTBEAT',
    'COMPRESS',
    'RHYTHMIC',
    'GRAINY',
    'BOUNCY',
    'RIPPLE',
    'RAINFALL',
    'TEMPO_TAP',
    'SIGNAL',
    'TEASE_1',
    'TEASE_2',
];

export function simulate(op, d) {
    const now = Date.now();
    const channel = d?.channel ?? 'A';
    if (!['A', 'B'].includes(channel)) return;
    switch (op) {
        case 'request_devices':
            return {simulated: true, devices: [{slotId: 'simulated', channels: ['A', 'B']}]};
        case 'add_intensity':
        case 'reduce_strength':
            if (!d?.channel || !bounded(d.value, 100)) return;
            const delta = op === 'add_intensity' ? d.value : -d.value;
            base[channel] = Math.max(0, Math.min(100, base[channel] + delta));
            break;
        case 'reset_intensity':
            if (!d?.channel) return;
            base[channel] = 0;
            delete temporary[channel];
            break;
        case 'clear_pulse':
            if (!d?.channel) return;
            if (pulse?.channel === channel) pulse = undefined;
            break;
        case 'clear_operate':
            if (d != null && (typeof d !== 'object' || Array.isArray(d))) return;
            for (const target of d?.channel ? [channel] : ['A', 'B']) {
                delete temporary[target];
                if (pulse?.channel === target) pulse = undefined;
            }
            break;
        case 'set_intensity':
            if (!d?.channel || !bounded(d.value, 100)) return;
            base[channel] = d.value;
            break;
        case 'set_temp_intensity':
            if (!bounded(d?.intensity, 100) || !bounded(d.duration, 60000)) return;
            temporary[channel] = {value: d.intensity, until: now + d.duration};
            break;
        case 'send_pulse':
            if (!bounded(d?.duration, 60000)) return;
            if (d.frames != null) {
                if (!validFrames(d.frames)) return;
                pulse = {channel, type: 'CUSTOM', until: now + d.duration};
            } else {
                if (!pulses.includes(d.type)) return;
                pulse = {channel, type: d.type, until: now + d.duration};
            }
            break;
        case 'ping':
            break;
        default:
            return;
    }
    const intensity = {...base};
    for (const [name, effect] of Object.entries(temporary)) {
        if (effect.until > now) intensity[name] = effect.value;
    }
    return {simulated: true, op, intensity, pulse: pulse?.until > now ? pulse : null};
}