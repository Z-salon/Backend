"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_routes_1 = __importDefault(require("../modules/auth/routes/auth.routes"));
const invitation_routes_1 = __importDefault(require("../modules/invitation/routes/invitation.routes"));
const member_routes_1 = __importDefault(require("../modules/business/routes/member.routes"));
const role_routes_1 = __importDefault(require("../modules/role/routes/role.routes"));
const business_configuration_routes_1 = __importDefault(require("../modules/business/routes/business-configuration.routes"));
const branch_routes_1 = __importDefault(require("../modules/business/routes/branch.routes"));
const branch_phone_routes_1 = __importDefault(require("../modules/business/routes/branch-phone.routes"));
const batch_create_routes_1 = __importDefault(require("../modules/business/routes/batch-create.routes"));
const service_category_routes_1 = __importDefault(require("../modules/services/routes/service-category.routes"));
const service_routes_1 = __importDefault(require("../modules/services/routes/service.routes"));
const staff_routes_1 = __importDefault(require("../modules/staff/routes/staff.routes"));
const customer_routes_1 = __importDefault(require("../modules/customer/routes/customer.routes"));
const availability_routes_1 = __importDefault(require("../modules/services/routes/availability.routes"));
const appointment_routes_1 = __importDefault(require("../modules/appointment/routes/appointment.routes"));
const appointment_follow_up_routes_1 = __importDefault(require("../modules/appointment/routes/appointment-follow-up.routes"));
const customer_appointment_routes_1 = __importDefault(require("../modules/customer/routes/customer-appointment.routes"));
const public_booking_routes_1 = __importDefault(require("../modules/appointment/routes/public-booking.routes"));
const customer_confirmation_routes_1 = __importDefault(require("../modules/appointment/routes/customer-confirmation.routes"));
const refund_request_routes_1 = __importDefault(require("../modules/payment/routes/refund-request.routes"));
const links_webhook_routes_1 = __importDefault(require("../modules/payment/routes/links-webhook.routes"));
const public_feedback_routes_1 = __importDefault(require("../modules/feedback/routes/public-feedback.routes"));
const admin_feedback_routes_1 = __importDefault(require("../modules/feedback/routes/admin-feedback.routes"));
const expense_routes_1 = __importDefault(require("../modules/finance/routes/expense.routes"));
const finance_report_routes_1 = __importDefault(require("../modules/finance/routes/finance-report.routes"));
const telegram_routes_1 = __importDefault(require("../modules/telegram/routes/telegram.routes"));
const router = (0, express_1.Router)();
router.use(`/auth`, auth_routes_1.default);
router.use(`/`, invitation_routes_1.default);
router.use(`/`, member_routes_1.default);
router.use(`/`, role_routes_1.default);
router.use(`/`, business_configuration_routes_1.default);
router.use(`/`, branch_routes_1.default);
router.use(`/`, branch_phone_routes_1.default);
router.use(`/`, batch_create_routes_1.default);
router.use(`/`, service_category_routes_1.default);
router.use(`/`, service_routes_1.default);
router.use(`/`, staff_routes_1.default);
router.use(`/`, customer_routes_1.default);
router.use(`/`, availability_routes_1.default);
router.use(`/`, appointment_routes_1.default);
router.use(`/`, appointment_follow_up_routes_1.default);
router.use(`/customer`, customer_appointment_routes_1.default);
router.use(`/public`, public_booking_routes_1.default);
router.use(`/public`, customer_confirmation_routes_1.default);
router.use(`/`, refund_request_routes_1.default);
router.use(`/payments`, links_webhook_routes_1.default);
router.use(`/feedback`, public_feedback_routes_1.default);
router.use(`/`, admin_feedback_routes_1.default);
router.use(`/`, finance_report_routes_1.default);
router.use(`/`, expense_routes_1.default);
router.use(`/telegram`, telegram_routes_1.default);
/**
 * @openapi
 * /health:
 *   get:
 *     tags: [Health]
 *     summary: Check API health
 *     responses:
 *       200: { description: API is healthy }
 */
router.get('/health', (req, res) => {
    res.json({ success: true, message: 'OK', timestamp: new Date().toISOString() });
});
exports.default = router;
