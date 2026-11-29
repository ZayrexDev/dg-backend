import qrcode from 'qrcode-terminal';
import {COYOTE_WAVEFORMS, DglabSocket, V4Channel} from 'dglab-kit';

const PULSE_FRAME_MS = 100;

function pulseFrames(type, duration, frames) {
    const source = frames ?? COYOTE_WAVEFORMS[type].raw;
    const count = Math.max(source.length, Math.ceil(duration / PULSE_FRAME_MS));
    return Array.from({length: count}, (_, index) => source[index % source.length]);
}

export function startRelay(url, extUrl) {
    let current;
    let retry;
    const peers = new Set();

    function connect() {
        const socket = new DglabSocket({url});
        current = socket;

        function disconnected() {
            if (current !== socket) return;
            current = undefined;
            peers.clear();
            socket.disconnect();
            retry = setTimeout(connect, 3000);
        }

        socket.on('client-attached', id => {
            if (current === socket) peers.add(id);
        });
        socket.on('client-disconnected', id => {
            if (current === socket) peers.delete(id);
        });
        socket.on('close', disconnected);
        socket.connect().then(({targetId}) => {
            if (current !== socket) return;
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
        async operate(op, d) {
            const socket = current;
            const peer = peers.values().next().value;
            const {devices} = await socket.requestDevices(peer);
            if (current !== socket || !peers.has(peer)) throw new Error('APP disconnected');
            if (devices.length !== 1 || !devices[0].slotId) return;
            const {slotId} = devices[0];
            const channel = V4Channel[d?.channel ?? 'A'];
            switch (op) {
                case 'clear_operate':
                    await socket.clearOperate(peer, d?.channel === undefined ? {slotId} : {slotId, channel});
                    break;
                case 'clear_pulse':
                    await socket.clearPulse(peer, slotId, channel);
                    break;
                case 'reset_intensity':
                case 'set_intensity':
                    await socket.resetIntensity(peer, slotId, channel);
                    break;
                case 'add_intensity':
                    await socket.addIntensity(peer, slotId, channel, d.value);
                    break;
                case 'reduce_strength':
                    await socket.reduceStrength(peer, slotId, channel, d.value);
                    break;
                case 'set_temp_intensity':
                    // device.op 在任务结束时才响应，等待会阻塞事件上报，因此只确认下发。
                    socket.setTempIntensity(peer, slotId, channel, d.intensity, d.duration, {immediate: true})
                        .catch(error => console.warn('set_temp_intensity failed:', error.message));
                    break;
                case 'send_pulse': {
                    // V4 约每 100ms 消费一帧，重复波形帧以覆盖 duration。
                    const frames = pulseFrames(d.type, d.duration, d.frames);
                    socket.sendPulse(peer, slotId, channel, d.duration, frames, {immediate: true})
                        .catch(error => console.warn('send_pulse failed:', error.message));
                    break;
                }
                default:
                    throw new Error('Unknown operation');
            }
            return slotId;
        },
        close() {
            clearTimeout(retry);
            const socket = current;
            current = undefined;
            peers.clear();
            socket?.disconnect();
        }
    };
}
