import mongoose from 'mongoose'

// Atomic named sequences for human-readable references (PAY-10001, KS-C-1001, …).
const counterSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false },
)

export const Counter = mongoose.model('Counter', counterSchema)

/** Returns `start + n` where n is the next value of the named sequence (1, 2, 3, …). */
export async function nextSequence(name, start = 0) {
  const doc = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { new: true, upsert: true })
  return start + doc.seq
}
