import {DglabSocket} from 'dglab-kit';

export function startRelay(url) {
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
            const pairingUrl = new URL(url);
            pairingUrl.searchParams.set('tid', targetId);
            console.log('APP 配对地址', pairingUrl.href);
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
        close() {
            clearTimeout(retry);
            const socket = current;
            current = undefined;
            peers.clear();
            socket?.disconnect();
        }
    };
}
