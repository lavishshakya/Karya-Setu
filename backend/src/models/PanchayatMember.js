import mongoose from 'mongoose'

export const WORK_STATUSES = ['employed', 'seeking']
export const GENDERS = ['Male', 'Female', 'Other']

const enrolmentSchema = new mongoose.Schema(
  {
    schemeId: { type: String, required: true, trim: true, maxlength: 40 },
    enrolledAt: { type: Date, default: Date.now },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false },
)

/**
 * A person in a gram panchayat's village worker registry. Many villagers are not on the
 * platform yet, so a member may be offline-only; `linkedUserId` ties them to a worker account.
 */
const panchayatMemberSchema = new mongoose.Schema(
  {
    panchayat: { type: String, required: true, trim: true, maxlength: 120 },
    district: { type: String, required: true, trim: true, maxlength: 80 },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    age: { type: Number, required: true, min: 14, max: 100 },
    gender: { type: String, enum: GENDERS, required: true },
    ward: { type: Number, required: true, min: 1, max: 50 },
    skill: { type: String, required: true, trim: true, maxlength: 80 },
    phone: { type: String, trim: true, default: '' },
    monthlyIncome: { type: Number, min: 0, max: 1000000, default: 0 },
    eShram: { type: Boolean, default: false },
    workStatus: { type: String, enum: WORK_STATUSES, default: 'seeking' },
    lastWorkedAt: { type: Date, default: null },
    enrolments: { type: [enrolmentSchema], default: () => [] },
    workerCode: { type: String, trim: true, maxlength: 64, default: '' },
    linkedUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
)

panchayatMemberSchema.index({ panchayat: 1, district: 1, ward: 1 })
// A platform worker can only be in one village registry.
panchayatMemberSchema.index(
  { linkedUserId: 1 },
  { unique: true, partialFilterExpression: { linkedUserId: { $type: 'objectId' } } },
)

export const PanchayatMember = mongoose.model('PanchayatMember', panchayatMemberSchema)
