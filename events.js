import {log} from './log.js';
import {createServer} from 'node:http';
import {simulate} from './simulator.js';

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

export function eventServer(token, relay, simulateDevice) {
    return createServer(async (req, res) => {
        const receivedAt = Date.now();
        const traceId = req.headers['x-trace-id'];
        const trace = typeof traceId === 'string'
            ? {id: traceId, t0: Number(req.headers['x-trace-t0']) || null, recv: receivedAt}
            : undefined;

        let event;

        function reply(status, result) {
            res.writeHead(status, {'Content-Type': 'application/json'});
            res.end(JSON.stringify(result));
            const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
            log(level, 'HTTP request', {
                method: req.method,
                op: typeof event?.op === 'string' ? event.op.slice(0, 64) : undefined,
                channel: ['A', 'B'].includes(event?.d?.channel) ? event.d.channel : undefined,
                traceId: trace?.id.slice(0, 128),
                status,
                durationMs: Date.now() - receivedAt,
                error: result.error
            });
        }

        if (req.headers.authorization !== 'Bearer ' + token) return reply(401, {error: 'Unauthorized'});
        if (req.url !== '/events') return reply(404, {error: 'Unknown path'});
        if (req.method !== 'POST') return reply(405, {error: 'POST required'});
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 16384) return reply(413, {error: 'Body too large'});
                chunks.push(chunk);
            }
            event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
            return reply(400, {error: 'Invalid JSON'});
        }
        if (relay && (event?.op === 'ping' || event?.op === 'request_devices')) {
            if (!relay.connected) return reply(503, {error: 'Waiting for APP'});
            try {
                if (event.op === 'request_devices') {
                    const {devices} = await relay.requestDevices();
                    return reply(200, {simulated: false, devices});
                }
                const start = performance.now();
                await relay.ping();
                return reply(200, {simulated: false, rttMs: Math.round(performance.now() - start)});
            } catch {
                return reply(502, {error: event.op === 'ping' ? 'Peer ping failed' : 'Device query failed'});
            }
        }
        if (simulateDevice === false) {
            const {op, d} = event ?? {};
            const operations = [
                'add_intensity', 'clear_operate', 'clear_pulse', 'reduce_strength',
                'reset_intensity', 'send_pulse', 'set_intensity', 'set_temp_intensity'
            ];
            if (!operations.includes(op)) return reply(501, {error: 'Unsupported relay operation'});
            if (d != null && (typeof d !== 'object' || Array.isArray(d))) return reply(400, {error: 'Invalid data'});
            if (op !== 'clear_operate' && d == null) return reply(400, {error: 'Missing data'});
            const channel = d?.channel;
            const optionalChannel = ['clear_operate', 'send_pulse', 'set_temp_intensity'].includes(op);
            if (!(optionalChannel && channel === undefined) && !['A', 'B'].includes(channel)) {
                return reply(400, {error: 'Expected channel A or B'});
            }
            if (['add_intensity', 'reduce_strength', 'set_intensity'].includes(op)) {
                if (!Number.isInteger(d.value) || d.value < 0 || d.value > 100) return reply(400, {error: 'Invalid value'});
                if (op === 'set_intensity' && d.value !== 0) return reply(501, {error: 'Only zero is supported'});
            }
            if (op === 'set_temp_intensity') {
                if (!Number.isInteger(d.intensity) || d.intensity < 0 || d.intensity > 100) {
                    return reply(400, {error: 'Invalid intensity'});
                }
                if (!Number.isInteger(d.duration) || d.duration < 0 || d.duration > 60000) {
                    return reply(400, {error: 'Invalid duration'});
                }
            }
            if (op === 'send_pulse') {
                if (d.frames != null) {
                    if (!Array.isArray(d.frames) || d.frames.length === 0 ||
                        !d.frames.every(frame => typeof frame === 'string' && /^[0-9a-fA-F]{16}$/.test(frame))) {
                        return reply(400, {error: 'Invalid frames'});
                    }
                } else if (!pulses.includes(d.type)) {
                    return reply(400, {error: 'Unsupported pulse type'});
                }
                if (!Number.isInteger(d.duration) || d.duration < 0 || d.duration > 60000) {
                    return reply(400, {error: 'Invalid duration'});
                }
            }
            if (!relay?.connected) return reply(503, {error: 'Waiting for APP'});
            try {
                const slotId = await relay.operate(op, d, trace);
                if (!slotId) return reply(409, {error: 'Expected exactly one connected device'});
                return reply(200, trace ? {simulated: false, op, slotId, trace} : {simulated: false, op, slotId});
            } catch {
                return reply(502, {error: 'Device operation failed'});
            }
        }
        const state = simulate(event?.op, event?.d);
        return state ? reply(200, state) : reply(400, {error: 'Invalid operation'});
    });
}
