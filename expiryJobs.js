
const cron = require('node-cron');
const pool = require('./db');

// Run expiry reminders every day at 3:00 AM
cron.schedule('0 3 * * *', async () => {
  try {
    const result = await pool.query(
      'SELECT send_expiry_reminders()'
    );

    console.log(
      'Expiry reminders created:',
      result.rows[0].send_expiry_reminders
    );
  } catch (err) {
    console.error('Expiry reminder job failed:', err.message);
  }
}, {
  timezone: 'Asia/Kolkata'
});

// Archive expired reports every day at 3:15 AM
cron.schedule('15 3 * * *', async () => {
  try {
    const result = await pool.query(
      'SELECT archive_expired_items()'
    );

    console.log(
      'Expired reports archived:',
      result.rows[0].archive_expired_items
    );
  } catch (err) {
    console.error('Archiving job failed:', err.message);
  }
}, {
  timezone: 'Asia/Kolkata'
});

console.log('Expiry reminder and archiving jobs scheduled.');

