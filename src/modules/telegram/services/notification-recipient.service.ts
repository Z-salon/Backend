import { prisma } from '../../../libs/prisma';

const ADMIN_SYSTEM_KEYS = ['OWNER', 'ADMIN'];

export interface AppointmentRecipientGroups {
  customerUserIds: string[];
  staffUserIds: string[];
  adminUserIds: string[];
}

/**
 * Resolves Z-Salon User IDs for notification recipients using existing
 * database relationships and strict multi-tenant salon/branch boundaries.
 *
 * Security invariants:
 * - Never resolves by Telegram username or client-supplied IDs/roles.
 * - Only returns ACTIVE User accounts.
 * - Admin/owner resolution is strictly scoped to the given `businessId`
 *   (and `branchId` when a role is BRANCH-scoped).
 */
export class NotificationRecipientService {
  /**
   * Resolve active Z-Salon User IDs matching a Customer record.
   * Because Customer has no userId FK, this matches CustomerPhone values
   * against User.phone (same convention as customer-appointment.service.ts).
   */
  async resolveCustomerUserIds(customerId: string): Promise<string[]> {
    const phones = await prisma.customerPhone.findMany({
      where: { customerId },
      select: { phone: true, normalizedPhone: true },
    });

    const candidatePhones = [
      ...new Set(
        phones
          .flatMap((p) => [p.normalizedPhone, p.phone])
          .filter((value): value is string => Boolean(value && value.trim()))
      ),
    ];

    if (candidatePhones.length === 0) {
      return [];
    }

    const users = await prisma.user.findMany({
      where: {
        phone: { in: candidatePhones },
        status: 'ACTIVE',
      },
      select: { id: true },
    });

    return [...new Set(users.map((u) => u.id))];
  }

  /**
   * Resolve active Z-Salon User IDs for staff assigned to an appointment.
   * Staff profiles without a linked `userId` or inactive staff are skipped.
   */
  async resolveAssignedStaffUserIds(appointmentId: string): Promise<string[]> {
    const assignments = await prisma.appointmentStaff.findMany({
      where: { appointmentId },
      select: {
        staff: {
          select: {
            status: true,
            userId: true,
            user: { select: { status: true } },
          },
        },
      },
    });

    const ids = new Set<string>();
    for (const assignment of assignments) {
      const staff = assignment.staff;
      if (
        staff &&
        staff.status === 'ACTIVE' &&
        staff.userId &&
        staff.user?.status === 'ACTIVE'
      ) {
        ids.add(staff.userId);
      }
    }

    return [...ids];
  }

  /**
   * Resolve active Owner/Admin User IDs for a specific salon & branch.
   *
   * Includes:
   * - `Business.owner_id` (if business and user are ACTIVE)
   * - Active `BusinessMember` rows in `businessId` with an active `OWNER` or
   *   `ADMIN` role that is either BUSINESS-scoped or BRANCH-scoped to `branchId`.
   */
  async resolveSalonAdminUserIds(businessId: string, branchId: string): Promise<string[]> {
    const [business, members] = await Promise.all([
      prisma.business.findUnique({
        where: { id: businessId },
        select: {
          status: true,
          owner_id: true,
          user: { select: { status: true } },
        },
      }),
      prisma.businessMember.findMany({
        where: {
          businessId,
          status: 'ACTIVE',
          user: { status: 'ACTIVE' },
          userRoles: {
            some: {
              role: {
                isActive: true,
                systemKey: { in: ADMIN_SYSTEM_KEYS },
              },
              OR: [
                { scopeType: 'BUSINESS' },
                {
                  scopeType: 'BRANCH',
                  branches: { some: { branchId } },
                },
              ],
            },
          },
        },
        select: { userId: true },
      }),
    ]);

    if (!business || business.status !== 'ACTIVE') {
      return [];
    }

    const ids = new Set<string>();
    if (business.user?.status === 'ACTIVE') {
      ids.add(business.owner_id);
    }
    for (const member of members) {
      ids.add(member.userId);
    }

    return [...ids];
  }

  /**
   * Resolve all recipient groups for an appointment, deduplicated across roles
   * with priority: customer > assigned staff > salon owner/admin.
   */
  async resolveAppointmentRecipients(params: {
    appointmentId: string;
    businessId: string;
    branchId: string;
    customerId: string;
    includeStaff?: boolean;
    includeAdmins?: boolean;
  }): Promise<AppointmentRecipientGroups> {
    const [customerUserIds, rawStaffUserIds, rawAdminUserIds] = await Promise.all([
      this.resolveCustomerUserIds(params.customerId),
      params.includeStaff
        ? this.resolveAssignedStaffUserIds(params.appointmentId)
        : Promise.resolve([]),
      params.includeAdmins
        ? this.resolveSalonAdminUserIds(params.businessId, params.branchId)
        : Promise.resolve([]),
    ]);

    const seen = new Set<string>(customerUserIds);

    const staffUserIds: string[] = [];
    for (const id of rawStaffUserIds) {
      if (!seen.has(id)) {
        seen.add(id);
        staffUserIds.push(id);
      }
    }

    const adminUserIds: string[] = [];
    for (const id of rawAdminUserIds) {
      if (!seen.has(id)) {
        seen.add(id);
        adminUserIds.push(id);
      }
    }

    return { customerUserIds, staffUserIds, adminUserIds };
  }
}

export const notificationRecipientService = new NotificationRecipientService();
