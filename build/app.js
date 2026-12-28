"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startServer = startServer;
const express_1 = __importDefault(require("express"));
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const cors_1 = __importDefault(require("cors"));
const helmet_1 = __importDefault(require("helmet"));
const swagger_ui_express_1 = __importDefault(require("swagger-ui-express"));
const env_1 = require("./config/env");
const swagger_1 = require("./config/swagger");
const routes_1 = __importDefault(require("./routes"));
const error_handler_1 = require("./middlewares/error-handler");
const telegram_bot_service_1 = require("./modules/telegram/services/telegram-bot.service");
const app = (0, express_1.default)();
app.use((0, helmet_1.default)({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
}));
app.use((0, cors_1.default)({
    origin: env_1.config.cors.origin,
    credentials: env_1.config.cors.credentials,
}));
app.use(express_1.default.json({
    verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
    },
}));
app.use(express_1.default.urlencoded({ extended: true }));
app.use((0, cookie_parser_1.default)(env_1.config.cookie.secret));
app.get('/api-docs.json', (_req, res) => {
    res.json(swagger_1.swaggerSpec);
});
app.use('/docs', swagger_ui_express_1.default.serve, swagger_ui_express_1.default.setup(swagger_1.swaggerSpec, {
    explorer: true,
    customSiteTitle: 'Z-Salon API Docs',
}));
app.use(env_1.config.apiPrefix, routes_1.default);
app.use(error_handler_1.notFoundHandler);
app.use(error_handler_1.errorHandler);
function syncTelegramWebhook() {
    return __awaiter(this, void 0, void 0, function* () {
        const { botToken, webhookUrl, webhookSecret } = env_1.config.telegram;
        if (!botToken || !webhookUrl || !webhookSecret) {
            console.warn('⚠️ Telegram webhook not auto-registered (missing TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_URL, or TELEGRAM_WEBHOOK_SECRET)');
            return;
        }
        if (!webhookUrl.startsWith('https://')) {
            console.warn('⚠️ Telegram webhook not auto-registered (TELEGRAM_WEBHOOK_URL must use HTTPS)');
            return;
        }
        try {
            yield telegram_bot_service_1.telegramBotService.setWebhook(webhookUrl, webhookSecret);
            console.log(`✅ Telegram webhook registered: ${webhookUrl}`);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            console.error(`❌ Failed to register Telegram webhook: ${message}`);
        }
    });
}
function startServer() {
    return __awaiter(this, void 0, void 0, function* () {
        // await connectRedis();
        // await registerScheduledJobs();
        return new Promise((resolve, reject) => {
            const server = app.listen(env_1.config.port, '0.0.0.0', () => {
                console.log(`🚀 Server running on port ${env_1.config.port} in ${env_1.config.nodeEnv} mode`);
                console.log(`📚 API available at http://localhost:${env_1.config.port}${env_1.config.apiPrefix}`);
                console.log(`📖 Swagger docs available at http://localhost:${env_1.config.port}/docs`);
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
    });
}
exports.default = app;
