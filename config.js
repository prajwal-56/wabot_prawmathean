// ============================================================
//  Bot Configuration
// ============================================================

export default {
  botName:     'waBot',
  version:     '2.0.0',
  prefix:      '.',      // Commands start with '.'  e.g. .ping  .help

  // Your WhatsApp number — international format, NO '+' or spaces
  ownerNumber: 'YOUR_NUMBER_HERE',  // e.g. 'YOUR_NUMBER_HERE' (country code + number, no + or spaces)

  // Groq AI Configuration
  // Get an API key from https://console.groq.com/keys
  // You can also export GROQ_API_KEY in your environment
  groqApiKey: process.env.GROQ_API_KEY || 'YOUR_GROQ_API_KEY',
  groqModel:  'llama-3.3-70b-versatile', // or 'qwen/qwen3.8-27b' / 'llama-3.1-8b-instant'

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
