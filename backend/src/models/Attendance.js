import mongoose from 'mongoose'

export const ATTENDANCE_STATUSES = ['present', 'absent', 'half']

const attendanceHistorySchema = new mongoose.Schema(
  {
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    at: { type: Date, default: Date.now },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    byRole: { type: String, default: 'employer' },
  },
  { _id: false },
)

const attendanceSchema = new mongoose.Schema(
  {
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      required: true,
      index: true,
    },
    workerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    employerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'JobApplication',
      required: true,
    },
    // Canonical YYYY-MM-DD calendar date so uniqueness is exact per job + worker + date.
    date: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    workDate: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ATTENDANCE_STATUSES,
      required: true,
    },
    checkIn: {
      type: String,
      trim: true,
      maxlength: 10,
      default: '',
    },
    hoursWorked: {
      type: Number,
      min: 0,
      max: 24,
      default: 0,
    },
    note: {
      type: String,
      trim: true,
      maxlength: 300,
      default: '',
    },
    markedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    markedByRole: {
      type: String,
      enum: ['employer', 'admin'],
      default: 'employer',
    },
    modifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    history: {
      type: [attendanceHistorySchema],
      default: () => [],
    },
  },
  { timestamps: true },
)

attendanceSchema.index({ jobId: 1, workerId: 1, date: 1 }, { unique: true })
attendanceSchema.index({ workerId: 1, workDate: -1 })
attendanceSchema.index({ employerId: 1, workDate: -1 })
attendanceSchema.index({ jobId: 1, workDate: -1 })

export const Attendance = mongoose.model('Attendance', attendanceSchema)
