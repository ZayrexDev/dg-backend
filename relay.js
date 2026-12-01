import {log} from './log.js';
import qrcode from 'qrcode-terminal';
import {COYOTE_WAVEFORMS, DglabSocket, V4Channel} from 'dglab-kit';

const PULSE_FRAME_MS = 100;
const IMMEDIATE_OPERATIONS = new Set(['set_temp_intensity', 'send_pulse']);
const DEVICES_REFRESH_MS = 60_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 2000;
const DEFAULT_KEEPALIVE_IDLE_MS = 600_000;

function pulseFrames(type, duration, frames) {
    const source = frames ?? COYOTE_WAVEFORMS[type].raw;
    const count = Math.max(source.length, Math.ceil(duration / PULSE_FRAME_MS));
    return Array.from({length: count}, (_, index) => source[index % source.length]);
}

export function startRelay(url, extUrl, keepAlive = {}) {
    let current;
    let retry;
    const peers = new Set();
    const deviceCache = {clientId: undefined, list: [], at: 0};
    const keepAliveInterval = keepAlive.intervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
    const keepAliveCutoff = keepAlive.idleCutoff === true;
    const keepAliveIdle = keepAlive.idleTimeoutMs ?? DEFAULT_KEEPALIVE_IDLE_MS;
    let lastActivityAt = 0;
    let keepAlivePending = false;
    let keepAliveFailures = 0;

    function rememberDevices(clientId, devices) {
        deviceCache.clientId = clientId;
        deviceCache.list = devices;
        deviceCache.at = Date.now();
    }

    function forgetDevices(clientId) {
        if (clientId === undefined || deviceCache.clientId === clientId) {
            deviceCache.clientId = undefined;
            deviceCache.list = [];
            deviceCache.at = 0;
        }
    }

    async function resolveSlotId(socket, peer) {
        if (deviceCache.clientId === peer && deviceCache.list.length === 1 && deviceCache.list[0].slotId) {
            return {slotId: deviceCache.list[0].slotId, cached: true};
        }
        const {devices} = await socket.requestDevices(peer);
        if (current === socket) rememberDevices(peer, devices);
        return {slotId: devices.length === 1 && devices[0].slotId ? devices[0].slotId : undefined, cached: false};
    }

    const refreshTimer = setInterval(() => {
        const socket = current;
        const peer = peers.values().next().value;
        if (!socket || peer === undefined) return;
        socket.requestDevices(peer)
            .then(({devices}) => {
                if (current === socket && peers.has(peer)) rememberDevices(peer, devices);
            })
            .catch(error => log('warn', 'Device refresh failed', {error: error.message}));
    }, DEVICES_REFRESH_MS);
    refreshTimer.unref?.();

    const keepAliveTimer = keepAliveInterval > 0 ? setInterval(() => {
        if (keepAlivePending) return;
        const socket = current;
        const peer = peers.values().next().value;
        if (!socket || peer === undefined) return;
        if (keepAliveCutoff && Date.now() - lastActivityAt > keepAliveIdle) return;
        keepAlivePending = true;
        socket.ping(peer, {timeout: 3000})
            .then(() => {
                keepAliveFailures = 0;
            })
            .catch(error => {
                if (keepAliveFailures++ === 0) log('warn', 'Keepalive ping failed', {error: error.message});
            })
            .finally(() => {
                keepAlivePending = false;
            });
    }, keepAliveInterval) : undefined;
    keepAliveTimer?.unref?.();
    if (keepAliveInterval > 0) {
        log('info', 'Keepalive started', {
            intervalMs: keepAliveInterval,
            idleCutoff: keepAliveCutoff,
            idleTimeoutMs: keepAliveCutoff ? keepAliveIdle : undefined
        });
    }

    function connect() {
        const socket = new DglabSocket({url});
        current = socket;

        function disconnected() {
            if (current !== socket) return;
            current = undefined;
            peers.clear();
            forgetDevices();
            socket.disconnect();
            log('warn', 'Relay disconnected, retrying in 3s');
            retry = setTimeout(connect, 3000);
        }

        socket.on('devices', (devices, clientId) => {
            if (current === socket) rememberDevices(clientId, devices);
        });
        socket.on('client-attached', id => {
            if (current !== socket) return;
            peers.add(id);
            lastActivityAt = Date.now();
            log('info', 'APP attached', {peers: peers.size});
        });
        socket.on('client-disconnected', id => {
            if (current !== socket) return;
            peers.delete(id);
            log('info', 'APP disconnected', {peers: peers.size});
            forgetDevices(id);
        });
        socket.on('close', disconnected);
        socket.connect().then(({targetId}) => {
            if (current !== socket) return;
            log('info', 'Relay connected');
            const pairingUrl = new URL(extUrl);
            pairingUrl.searchParams.set('tid', targetId);
            console.log('APP 配对地址', pairingUrl.href);
            const appLink = 'https://dungeon-lab.cn/s/?v=1&action=socket&url=' + encodeURIComponent(pairingUrl.href);
            qrcode.generate(appLink, {small: true});
        }).catch(disconnected);
    }

    connect();
    return {
        get connected() {
            return peers.size > 0;
        },
        requestDevices() {
            return current.requestDevices(peers.values().next().value);
        },
        ping() {
            return current.ping(peers.values().next().value, {timeout: 3000});
        },
        async operate(op, d, trace) {
            const socket = current;
            const peer = peers.values().next().value;
            lastActivityAt = Date.now();
            const devicesStart = Date.now();
            const {slotId, cached} = await resolveSlotId(socket, peer);
            const devicesEnd = Date.now();
            if (current !== socket || !peers.has(peer)) throw new Error('APP disconnected');
            if (!slotId) return;
            const channel = V4Channel[d?.channel ?? 'A'];
            let request;
            switch (op) {
                case 'clear_operate':
                    request = socket.clearOperate(peer, d?.channel === undefined ? {slotId} : {slotId, channel});
                    break;
                case 'clear_pulse':
                    request = socket.clearPulse(peer, slotId, channel);
                    break;
                case 'reset_intensity':
                case 'set_intensity':
                    request = socket.resetIntensity(peer, slotId, channel);
                    break;
                case 'add_intensity':
                    request = socket.addIntensity(peer, slotId, channel, d.value);
                    break;
                case 'reduce_strength':
                    request = socket.reduceStrength(peer, slotId, channel, d.value);
                    break;
                case 'set_temp_intensity':
                    request = socket.setTempIntensity(peer, slotId, channel, d.intensity, d.duration, {immediate: true});
                    break;
                case 'send_pulse':
                    request = socket.sendPulse(peer, slotId, channel, d.duration,
                        pulseFrames(d.type, d.duration, d.frames), {immediate: true});
                    break;
                default:
                    throw new Error('Unknown operation');
            }
            const sent = Date.now();
            if (trace) {
                Object.assign(trace, {
                    op,
                    devicesCached: cached,
                    devicesStart,
                    devicesEnd,
                    sent,
                    requestId: request.requestId
                });
                console.log('LAT ' + JSON.stringify(trace));
            }
            if (IMMEDIATE_OPERATIONS.has(op)) {
                request
                    .then(() => trace && console.log('LAT ' + JSON.stringify({id: trace.id, op, ack: Date.now()})))
                    .catch(error => {
                        log('warn', 'Device operation failed', {op, traceId: trace?.id, error: error.message});
                        forgetDevices(peer);
                    });
            } else {
                try {
                    await request;
                } catch (error) {
                    forgetDevices(peer);
                    throw error;
                }
                if (trace) console.log('LAT ' + JSON.stringify({id: trace.id, op, ack: Date.now()}));
            }
            return slotId;
        },
        close() {
            clearTimeout(retry);
            clearInterval(refreshTimer);
            clearInterval(keepAliveTimer);
            const socket = current;
            current = undefined;
            peers.clear();
            forgetDevices();
            socket?.disconnect();
        }
    };
}
