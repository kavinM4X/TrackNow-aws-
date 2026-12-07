const mongoose = require('mongoose');
const { attachDbCommandMonitor } = require('./utils/dbMonitor');

let connectPromise = null;
let listenersAttached = false;

function attachLifecycleListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('disconnected', () => {
    console.warn('MongoDB disconnected');
  });

  mongoose.connection.on('reconnected', () => {
    console.log('MongoDB reconnected');
  });

  mongoose.connection.on('error', (err) => {
    console.error('MongoDB runtime error:', err.message);
  });
}

async function connectDB() {
  if (mongoose.connection.readyState === 1) {
    attachDbCommandMonitor(mongoose.connection.getClient());
    return mongoose.connection;
  }

  if (connectPromise) {
    return connectPromise;
  }

  attachLifecycleListeners();
  const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/tracknow';

  connectPromise = mongoose
    .connect(mongoUri, {
      maxPoolSize: 25,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
      monitorCommands: true
    })
    .then(() => {
      attachDbCommandMonitor(mongoose.connection.getClient());
      return mongoose.connection;
    })
    .catch((err) => {
      connectPromise = null;
      console.error('MongoDB Connection Error:', err.message);
      if (mongoUri.includes('mongodb+srv')) {
        console.error(
          'Atlas tip: check IP allowlist (add EC2 public/Elastic IP), username/password, and database name.'
        );
      }
      throw err;
    });

  return connectPromise;
}

async function closeDB() {
  connectPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
}

module.exports = { connectDB, closeDB, mongoose };
