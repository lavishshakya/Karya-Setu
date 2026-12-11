import mongoose from 'mongoose'

export const ACTIVITY_TYPES = ['user', 'verify', 'dispute', 'payment', 'panchayat', 'job', 'application', 'attendance']

// Audit trail of platform actions, shown as the admin dashboard's activity feed.
const activityLogSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ACTIVITY_TYPES, required: true },
    action: { type: String, required: true, trim: true, maxlength: 60 },
    text: { type: String, required: true, trim: true, maxlength: 300 },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    actorRole: { type: String, default: 'system' },
    targetType: { type: String, trim: true, maxlength: 40, default: '' },
    targetId: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

activityLogSchema.index({ createdAt: -1 })

export const ActivityLog = mongoose.model('ActivityLog', activityLogSchema)

/** Best-effort: an audit write must never fail the request that triggered it. */
export async function logActivity({ type, action, text, actor, targetType = '', targetId = null }) {
  try {
    await ActivityLog.create({
      type,
      action,
      text,
      actorId: actor?.id ?? null,
      actorRole: actor?.role ?? 'system',
      targetType,
      targetId,
    })
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') console.error('[activity-log]', err?.message)
  }
}
