const client = require('prom-client');

const register = new client.Registry();
client.collectDefaultMetrics({ register, prefix: 'tracknow_nodejs_' });

module.exports = { client, register };

