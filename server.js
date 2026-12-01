import {log} from './log.js';
import {readFile} from 'node:fs/promises';
import {startRelay} from './relay.js';
import {eventServer} from './events.js';

const config = JSON.parse(await readFile('config.json', 'utf8'));
if (typeof config.token !== 'string' || !config.token.trim()) throw new Error('Missing token');
if (typeof config.host !== 'string' || !config.host.trim()) throw new Error('Missing host');
if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Invalid port');
if (config.relayUrl && !['ws:', 'wss:'].includes(new URL(config.relayUrl).protocol))
    throw new Error('Expected ws or wss relayUrl');

// Omitted in older configs: retain relay queries and simulated operations.
const {simulateDevice} = config;
if (simulateDevice !== undefined && typeof simulateDevice !== 'boolean') throw new Error('Expected boolean simulateDevice');
if (simulateDevice === false && !config.relayUrl) throw new Error('relayUrl required when simulateDevice is false');

// Omitted in older configs: keepalive defaults to always-on every 2s.
const {keepAlive} = config;
if (keepAlive !== undefined) {
    if (typeof keepAlive !== 'object' || keepAlive === null || Array.isArray(keepAlive))
        throw new Error('Invalid keepAlive');
    if (keepAlive.intervalMs !== undefined && (!Number.isInteger(keepAlive.intervalMs) || keepAlive.intervalMs < 0))
        throw new Error('Invalid keepAlive.intervalMs');
    if (keepAlive.idleCutoff !== undefined && typeof keepAlive.idleCutoff !== 'boolean')
        throw new Error('Invalid keepAlive.idleCutoff');
    if (keepAlive.idleTimeoutMs !== undefined && (!Number.isInteger(keepAlive.idleTimeoutMs) || keepAlive.idleTimeoutMs < 0))
        throw new Error('Invalid keepAlive.idleTimeoutMs');
}

const extUrl = config.relayExtUrl ? config.relayExtUrl : config.relayUrl;
const relay = simulateDevice !== true && config.relayUrl ? startRelay(config.relayUrl, extUrl, keepAlive) : undefined;
const server = eventServer(config.token, relay, simulateDevice);
server.listen(config.port, config.host, () => {
    const mode = simulateDevice === false ? 'relay' : relay ? 'relay queries, simulated operations' : 'simulated';
    log('info', 'Backend listening', {host: config.host, port: config.port, mode});
});
server.once('close', () => log('info', 'Backend stopped'));

function stop() {
    relay?.close();
    server.close();
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
