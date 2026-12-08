import mongoose from 'mongoose'

export const EVENT_KINDS = ['Camp', 'Job fair', 'Training']

const panchayatEventSchema = new mongoose.Schema(
  {
    panchayat: { type: String, required: true, trim: true, maxlength: 120 },
    district: { type: String, required: true, trim: true, maxlength: 80 },
    title: { type: String, required: true, trim: true, minlength: 3, maxlength: 140 },
    kind: { type: String, enum: EVENT_KINDS, required: true },
    date: { type: Date, required: true },
    place: { type: String, required: true, trim: true, maxlength: 160 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
)

panchayatEventSchema.index({ panchayat: 1, district: 1, date: 1 })

export const PanchayatEvent = mongoose.model('PanchayatEvent', panchayatEventSchema)
