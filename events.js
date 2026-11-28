import {createServer} from 'node:http';
import {simulate} from './simulator.js';

export function eventServer(token, relay) {
    return createServer(async (req, res) => {
        function reply(status, result) {
            res.writeHead(status, {'Content-Type': 'application/json'});
            res.end(JSON.stringify(result));
        }

        if (req.headers.authorization !== 'Bearer ' + token) return reply(401, {error: 'Unauthorized'});
        if (req.url !== '/events') return reply(404, {error: 'Unknown path'});
        if (req.method !== 'POST') return reply(405, {error: 'POST required'});
        let event;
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
        const state = simulate(event?.op, event?.d);
        return state ? reply(200, state) : reply(400, {error: 'Invalid operation'});
    });
}
