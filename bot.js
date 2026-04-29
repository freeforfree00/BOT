require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");
const axios = require("axios");
const QRCode = require("qrcode");

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const ADMIN_ID = Number(process.env.ADMIN_ID);

const BTC_ADDRESS = process.env.BTC_ADDRESS;
const ETH_ADDRESS = process.env.ETH_ADDRESS;
const LTC_ADDRESS = process.env.LTC_ADDRESS;
const USDT_ERC20_ADDRESS = process.env.USDT_ADDRESS;
const USDT_TRC20_ADDRESS = process.env.USDT_TRC20_ADDRESS;

const orders = {};
const pendingPayments = new Map();

// Stake Predictor APK plans
const PLANS = {
  "24h":    { name: "Stake Predictor APK — 24 Hours",     price: 70   },
  "3days":  { name: "Stake Predictor APK — 3 Days",       price: 100  },
  "7days":  { name: "Stake Predictor APK — 7 Days",       price: 145  },
  "30days": { name: "Stake Predictor APK — 30 Days",      price: 300  },
  "source": { name: "Full Source Code", price: 10000 }
};

const credentials = [];
let i = 0;
while (true) {
  const cred = process.env[`CREDENTIALS${i ? i : ''}`];
  if (!cred) break;
  credentials.push(cred);
  i++;
}

if (credentials.length === 0) {
  console.error("No credentials found in .env! Add CREDENTIALS lines.");
  process.exit(1);
}

console.log(`Loaded ${credentials.length} credentials from .env`);

function pickRandomCredential() {
  return credentials[Math.floor(Math.random() * credentials.length)];
}

async function getPrice(coinId) {
  try {
    const res = await axios.get(`https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=usd`);
    return res.data[coinId].usd;
  } catch (e) {
    console.error(`${coinId} price fetch failed:`, e.message);
    return null;
  }
}

async function calculateAmount(usd, coin) {
  let price;
  if (coin === "BTC") price = await getPrice("bitcoin");
  else if (coin === "ETH") price = await getPrice("ethereum");
  else if (coin === "LTC") price = await getPrice("litecoin");
  else return usd.toFixed(2); // USDT fixed

  if (!price) return null;
  return ((usd / price) * 1.01).toFixed(8);
}

bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  const buttons = Object.keys(PLANS).map(key => [{
    text: PLANS[key].name + " — $" + PLANS[key].price,
    callback_data: `plan_${key}`
  }]);

  bot.sendMessage(chatId, "Choose your Stake Predictor plan:", {
    reply_markup: { inline_keyboard: buttons }
  });
});

bot.on("callback_query", async (query) => {
  const data = query.data;
  const chatId = query.message.chat.id;

  if (data.startsWith("plan_")) {
    const planKey = data.split("_")[1];
    const plan = PLANS[planKey];
    bot.sendMessage(chatId, `You selected: ${plan.name}\nTotal: $${plan.price}\n\nChoose payment method:`, {
      reply_markup: {
        inline_keyboard: [
          [{ text: "BTC", callback_data: `pay_BTC_${planKey}` }],
          [{ text: "ETH", callback_data: `pay_ETH_${planKey}` }],
          [{ text: "LTC", callback_data: `pay_LTC_${planKey}` }],
          [{ text: "USDT ERC20", callback_data: `pay_USDT_ERC20_${planKey}` }],
          [{ text: "USDT TRC20", callback_data: `pay_USDT_TRC20_${planKey}` }]
        ]
      }
    });
    return bot.answerCallbackQuery(query.id);
  }

  if (data.startsWith("pay_")) {
    const parts = data.split("_");
    const coin = parts[1];
    const planKey = parts[parts.length - 1];
    let network = "";
    if (coin === "USDT") network = parts[2];

    const plan = PLANS[planKey];
    let amount = await calculateAmount(plan.price, coin);
    if (!amount) {
      return bot.sendMessage(chatId, `Can't fetch ${coin} price right now, try later asshole.`);
    }

    const orderId = `PAY-${Math.floor(100000 + Math.random() * 900000)}`;
    const now = Date.now();

    orders[orderId] = query.from.id;
    pendingPayments.set(orderId, { 
      userId: query.from.id, 
      planKey, 
      amount, 
      currency: coin + (network ? ` (${network})` : ""), 
      createdAt: now 
    });

    let address, uri = address;
    if (coin === "BTC") {
      address = BTC_ADDRESS;
      uri = `bitcoin:${address}?amount=${parseFloat(amount).toFixed(8)}`;
    } else if (coin === "ETH") {
      address = ETH_ADDRESS;
      uri = `ethereum:${address}?value=${Math.floor(parseFloat(amount) * 1e18)}`;
    } else if (coin === "LTC") {
      address = LTC_ADDRESS;
      uri = `litecoin:${address}?amount=${parseFloat(amount).toFixed(8)}`;
    } else if (coin === "USDT" && network === "ERC20") {
      address = USDT_ERC20_ADDRESS;
      uri = address; // plain for ERC20 USDT
    } else if (coin === "USDT" && network === "TRC20") {
      address = USDT_TRC20_ADDRESS;
      uri = `tron:${address}?amount=${parseFloat(amount).toFixed(6)}`;
    }

    let qrBase64 = null;
    try {
      qrBase64 = await QRCode.toDataURL(uri, {
        width: 280,
        margin: 1,
        color: { dark: '#000000ff', light: '#ffffffff' },
        errorCorrectionLevel: 'H'
      });
    } catch (err) {
      console.error(`${coin} QR failed:`, err);
    }

    const text = 
      `Send EXACTLY ${amount} ${coin}${network ? ` (${network})` : ""}\n\n` +
      `For: ${plan.name}\n\n` +
      `Address (press to copy):\n\`${address}\`\n\n` +
      `Correct network required. 45 minutes max.`;

    const markup = {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [[{ text: "I HAVE SENT THE PAYMENT", callback_data: `confirm_${orderId}` }]]
      }
    };

    if (qrBase64) {
      await bot.sendPhoto(chatId, Buffer.from(qrBase64.split(",")[1], "base64"), {
        caption: text,
        ...markup
      });
    } else {
      await bot.sendMessage(chatId, text + "\n\n(QR failed – copy address manually)", markup);
    }

    return bot.answerCallbackQuery(query.id);
  }

  if (data.startsWith("confirm_")) {
    const orderId = data.split("_")[1];
    const info = pendingPayments.get(orderId);

    if (!info) {
      bot.sendMessage(chatId, "Order expired or not found.");
      return bot.answerCallbackQuery(query.id);
    }

    if (Date.now() - info.createdAt > 45 * 60 * 1000) {
      pendingPayments.delete(orderId);
      delete orders[orderId];
      bot.sendMessage(chatId, "Time expired.");
      return bot.answerCallbackQuery(query.id);
    }

    await bot.sendMessage(ADMIN_ID,
      `💰 NEW PAYMENT (Stake Predictor)\n\n` +
      `Order: ${orderId}\n` +
      `User: ${info.userId}\n` +
      `Plan: ${PLANS[info.planKey].name}\n` +
      `Amount: ${info.amount} ${info.currency}\n` +
      `Time: ${new Date(info.createdAt).toISOString()}\n\n` +
      `Decide:`,
      {
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ APPROVE", callback_data: `admin_approve_${orderId}` },
            { text: "❌ REJECT", callback_data: `admin_reject_${orderId}` }
          ]]
        }
      }
    );

    await bot.sendMessage(chatId, "Request sent to admin. Waiting...");
    bot.answerCallbackQuery(query.id);
  }

  if (data.startsWith("admin_approve_")) {
    if (query.from.id !== ADMIN_ID) return bot.answerCallbackQuery(query.id, { text: "Not allowed", show_alert: true });
    const orderId = data.split("_")[2];
    const userId = orders[orderId] || pendingPayments.get(orderId)?.userId;

    if (userId) {
      const cred = pickRandomCredential();
      await bot.sendMessage(userId, `✅ Approved!\n\n${cred}\n\nYour Stake Predictor access ready.\nEnjoy.`);
      await bot.editMessageText(query.message.text + "\n\n✅ APPROVED", {
        chat_id: chatId,
        message_id: query.message.message_id,
        reply_markup: { inline_keyboard: [] }
      });
      pendingPayments.delete(orderId);
      delete orders[orderId];
    } else {
      bot.sendMessage(chatId, `Order not found.`);
    }
    bot.answerCallbackQuery(query.id);
  }

  if (data.startsWith("admin_reject_")) {
    if (query.from.id !== ADMIN_ID) return bot.answerCallbackQuery(query.id, { text: "Not allowed", show_alert: true });
    const orderId = data.split("_")[2];
    const userId = orders[orderId] || pendingPayments.get(orderId)?.userId;

    if (userId) {
      await bot.sendMessage(userId, `❌ Rejected.\nOrder ${orderId} cancelled.`);
      await bot.editMessageText(query.message.text + "\n\n❌ REJECTED", {
        chat_id: chatId,
        message_id: query.message.message_id,
        reply_markup: { inline_keyboard: [] }
      });
      pendingPayments.delete(orderId);
      delete orders[orderId];
    } else {
      bot.sendMessage(chatId, `Order not found.`);
    }
    bot.answerCallbackQuery(query.id);
  }

  bot.answerCallbackQuery(query.id);
});

console.log("Stake Predictor bot running...");
