const mongoose = require('mongoose');

let connectPromise = null;

async function connectDB() {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/tracknow';

  connectPromise = mongoose
    .connect(mongoUri, {
      maxPoolSize: 50,
      minPoolSize: 5,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000
    })
    .then(() => mongoose.connection)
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

module.exports = { connectDB, mongoose };
