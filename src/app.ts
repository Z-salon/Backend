import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { config } from './config/env';
import { swaggerSpec } from './config/swagger';
import routes from './routes';
import { errorHandler, notFoundHandler } from './middlewares/error-handler';
import { connectRedis } from './config/redis';
import { registerScheduledJobs } from './config/scheduler';
import { telegramBotService } from './modules/telegram/services/telegram-bot.service';

const app = express();

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

app.use(cors({
  origin: config.cors.origin,
  credentials: config.cors.credentials,
}));

app.use(express.json({
  verify: (req: any, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(config.cookie.secret));

app.get('/api-docs.json', (_req, res) => {
  res.json(swaggerSpec);
});

app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  explorer: true,
  customSiteTitle: 'Z-Salon API Docs',
}));

app.use(config.apiPrefix, routes);

app.use(notFoundHandler);
app.use(errorHandler);

async function syncTelegramWebhook(): Promise<void> {
  const { botToken, webhookUrl, webhookSecret } = config.telegram;
  if (!botToken || !webhookUrl || !webhookSecret) {
    console.warn('⚠️ Telegram webhook not auto-registered (missing TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_URL, or TELEGRAM_WEBHOOK_SECRET)');
    return;
  }

  if (!webhookUrl.startsWith('https://')) {
    console.warn('⚠️ Telegram webhook not auto-registered (TELEGRAM_WEBHOOK_URL must use HTTPS)');
    return;
  }

  try {
    await telegramBotService.setWebhook(webhookUrl, webhookSecret);
    console.log(`✅ Telegram webhook registered: ${webhookUrl}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`❌ Failed to register Telegram webhook: ${message}`);
  }
}

export async function startServer(): Promise<void> {
  // await connectRedis();
  // await registerScheduledJobs();
  
  return new Promise<void>((resolve, reject) => {
    const server = app.listen(config.port, '0.0.0.0', () => {
      console.log(`🚀 Server running on port ${config.port} in ${config.nodeEnv} mode`);
      console.log(`📚 API available at http://localhost:${config.port}${config.apiPrefix}`);
      console.log(`📖 Swagger docs available at http://localhost:${config.port}/docs`);
      const address = server.address();
      console.log(`🔍 Actual server address:`, address);
      void syncTelegramWebhook();
      resolve();
    });
    
    server.on('error', (err) => {
      console.error('❌ Server error:', err);
      reject(err);
    });
  });
}

export default app;