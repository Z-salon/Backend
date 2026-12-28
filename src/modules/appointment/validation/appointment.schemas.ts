import { z } from 'zod';
import { AppointmentStatus, BookingSource } from '@prisma/client';

export const appointmentCreateSchema = z.object({
  branchId: z.string().uuid('Invalid branch ID'),
  customerId: z.string().uuid('Invalid customer ID'),
  serviceId: z.string().uuid('Invalid service ID'),
  staffId: z.string().uuid('staffId is required'),
  scheduledStart: z.string().datetime({ message: 'Invalid scheduled start datetime' }),
  // Client-supplied scheduledEnd is ignored; duration is derived server-side.
  scheduledEnd: z.string().datetime({ message: 'Invalid scheduled end datetime' }).optional(),
  notes: z.string().max(1000).optional(),
  internalNotes: z.string().max(1000).optional(),
  bookingSource: z.nativeEnum(BookingSource).default(BookingSource.ONLINE),
});

export const appointmentWalkInSchema = z.object({
  branchId: z.string().uuid('Invalid branch ID'),
  customerId: z.string().uuid('Invalid customer ID'),
  serviceId: z.string().uuid('Invalid service ID'),
  staffId: z.string().uuid('staffId is required'),
  scheduledStart: z.string().datetime({ message: 'Invalid scheduled start datetime' }).optional(),
  scheduledEnd: z.string().datetime({ message: 'Invalid scheduled end datetime' }).optional(),
  notes: z.string().max(1000).optional(),
  internalNotes: z.string().max(1000).optional(),
});

export const appointmentStaffBookingSchema = z.object({
  branchId: z.string().uuid('Invalid branch ID'),
  customerId: z.string().uuid('Invalid customer ID'),
  serviceId: z.string().uuid('Invalid service ID'),
  staffId: z.string().uuid('staffId is required'),
  scheduledStart: z.string().datetime({ message: 'Invalid scheduled start datetime' }),
  scheduledEnd: z.string().datetime({ message: 'Invalid scheduled end datetime' }).optional(),
  notes: z.string().max(1000).optional(),
  internalNotes: z.string().max(1000).optional(),
  bookingSource: z.enum(['STAFF', 'PHONE']).default('STAFF'),
  paymentMethodId: z.string().uuid('Invalid payment method ID').optional(),
  amount: z.number().positive().optional(),
  paymentReference: z.string().max(200).optional(),
});

export const publicBookingSchema = z.object({
  verificationToken: z.string().min(1, 'OTP verification token is required'),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  phone: z.string().min(1),
  branchId: z.string().uuid('Invalid branch ID'),
  serviceId: z.string().uuid('Invalid service ID'),
  staffId: z.string().uuid('staffId is required'),
  scheduledStart: z.string().datetime({ message: 'Invalid scheduled start datetime' }),
  scheduledEnd: z.string().datetime({ message: 'Invalid scheduled end datetime' }).optional(),
  notes: z.string().max(1000).optional(),
});

export const publicReceiptSchema = z.object({
  paymentMethodId: z.string().uuid('Invalid payment method ID'),
  submittedAmount: z.number().positive().optional(),
  receiptImageUrl: z.string().url('A valid receipt image URL is required'),
  receiptImagePublicId: z.string().min(1, 'Receipt image public ID is required'),
  receiptUrl: z.string().url('A valid receipt verification URL is required').optional(),
  customerNote: z.string().max(1000).optional(),
});

export const appointmentUpdateSchema = z.object({
  notes: z.string().max(1000).nullable().optional(),
  internalNotes: z.string().max(1000).nullable().optional(),
  // Refund policy override fields (null = remove override, inherit from branch)
  refundPolicyTypeOverride: z.enum(['NO_REFUND', 'FULL_REFUND', 'PARTIAL_REFUND']).nullable().optional(),
  refundPercentageOverride: z.number().int().min(0).max(100).nullable().optional(),
  refundDeadlineHoursOverride: z.number().int().min(0).nullable().optional(),
}).strict().refine(data => Object.keys(data).length > 0, {
  message: 'At least one field must be provided for update',
}).refine(
  (data) => {
    // If refundPolicyTypeOverride is PARTIAL_REFUND, refundPercentageOverride is required
    if (data.refundPolicyTypeOverride === 'PARTIAL_REFUND' && (data.refundPercentageOverride === undefined || data.refundPercentageOverride === null)) {
      return false;
    }
    // If refundPolicyTypeOverride is provided but not PARTIAL_REFUND, percentage is optional
    return true;
  },
  { message: 'PARTIAL_REFUND requires refundPercentageOverride (0 < percentage < 100)' }
);

export const appointmentRescheduleSchema = z.object({
  newStartTime: z.string().datetime({ message: 'Invalid start datetime' }),
  reason: z.string().max(500).optional(),
  staffId: z.string().uuid('Invalid staff ID').optional(),
});

export const appointmentServiceChangeSchema = z.object({
  serviceId: z.string().uuid('Invalid service ID'),
});

export const appointmentStatusUpdateSchema = z.object({
  status: z.nativeEnum(AppointmentStatus, { required_error: 'Status is required' }),
  reason: z.string().max(500).optional(),
});

export const appointmentListQuerySchema = z.object({
  branchId: z.string().uuid('Invalid branch ID').optional(),
  customerId: z.string().uuid('Invalid customer ID').optional(),
  serviceId: z.string().uuid('Invalid service ID').optional(),
  staffId: z.string().uuid('Invalid staff ID').optional(),
  status: z.nativeEnum(AppointmentStatus).optional(),
  bookingSource: z.nativeEnum(BookingSource).optional(),
  startDate: z.string().datetime({ message: 'Invalid start date format' }).optional(),
  endDate: z.string().datetime({ message: 'Invalid end date format' }).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export const appointmentStaffAssignSchema = z.object({
  staffId: z.string().uuid('staffId is required'),
});

export const appointmentStatusTransitionSchema = z.object({
  status: z.nativeEnum(AppointmentStatus, { required_error: 'Status is required' }),
  reason: z.string().max(500).optional(),
  // Optional actual completion time (ISO 8601), used for early release when the
  // service finished before the staff member gets to release the appointment.
  actualEnd: z.string().datetime({ message: 'Invalid actualEnd datetime' }).optional(),
});

/**
 * Operational extension of an IN_PROGRESS appointment.
 * Typical values are 15/30/45/60 minutes; any positive whole number up to 480 is allowed.
 */
export const appointmentExtensionSchema = z.object({
  extensionMinutes: z
    .number({ invalid_type_error: 'extensionMinutes must be a number' })
    .int('extensionMinutes must be a whole number of minutes')
    .positive('extensionMinutes must be greater than zero')
    .max(480, 'extensionMinutes cannot exceed 480'),
  reason: z.string().max(500).optional(),
});