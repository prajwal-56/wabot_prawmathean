// ============================================================
//  Bot Configuration
// ============================================================

export default {
  botName:     'waBot',
  version:     '2.0.0',
  prefix:      '.',      // Commands start with '.'  e.g. .ping  .help

  // Your WhatsApp number — international format, NO '+' or spaces
  // Example: +91 98765 43210  →  'YOUR_NUMBER_HERE'
  ownerNumber: 'YOUR_NUMBER_HERE',  // e.g. 'YOUR_NUMBER_HERE' (country code + number, no + or spaces)

  // PRIVATE MODE
  // true  → Only numbers in allowedNumbers (+ ownerNumber) can use the bot
  // false → Anyone can use the bot
  private: false,

  // Numbers allowed to use the bot when private: true
  // ownerNumber is ALWAYS allowed regardless of this list
  allowedNumbers: [
    'YOUR_NUMBER_HERE',  // add your number here
    // '91XXXXXXXXXX', // add a friend here if needed
  ],
};
