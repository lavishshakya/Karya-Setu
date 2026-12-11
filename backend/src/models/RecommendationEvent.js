import mongoose from 'mongoose'

export const RL_EVENT_TYPES = [
  'impression',
  'viewed',
  'applied',
  'accepted',
  'completed',
  'dismissed',
  'rejected',
  'helpful',
]

export const RL_EVENT_REWARDS = {
  impression: 0,
  viewed: 1,
  applied: 5,
  accepted: 10,
  completed: 20,
  dismissed: -3,
  rejected: -5,
  helpful: 1,
}

const recommendationEventSchema = new mongoose.Schema(
  {
    workerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true, index: true },
    eventType: { type: String, enum: RL_EVENT_TYPES, required: true, index: true },
    policy: { type: String, trim: true, default: 'rule_based' },
    reward: { type: Number, required: true, default: 0 },
    qValue: { type: Number, default: null },
    rlScore: { type: Number, default: null },
    ruleScore: { type: Number, default: null },
    rankPosition: { type: Number, default: null },
    isSimulated: { type: Boolean, default: false },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
)

// Deduplicate non-impression reward-bearing lifecycle events per (workerId, jobId, eventType)
// so delayed rewards (viewed -> applied -> accepted -> completed) are never double-counted.
recommendationEventSchema.index(
  { workerId: 1, jobId: 1, eventType: 1 },
  {
    unique: true,
    partialFilterExpression: {
      eventType: { $in: ['viewed', 'applied', 'accepted', 'completed', 'dismissed', 'rejected', 'helpful'] },
    },
  },
)
recommendationEventSchema.index({ createdAt: -1 })

export const RecommendationEvent = mongoose.model('RecommendationEvent', recommendationEventSchema)
