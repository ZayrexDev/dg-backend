export function log(level, message, fields = {}) {
    console[level](JSON.stringify({time: new Date().toISOString(), level, message, ...fields}));
}
