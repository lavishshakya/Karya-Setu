import { Router } from 'express'
import { Attendance } from '../models/Attendance.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { Job } from '../models/Job.js'
import { JobApplication } from '../models/JobApplication.js'
import { serializeAttendance, summarizeAttendance } from './attendanceRoutes.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { assertObjectId } from '../utils/query.js'

export function createWorkHistoryRouter(_config, { authenticate, requireRole }) {
  const router = Router()
  router.use(authenticate, requireRole('worker'))

  // GET /api/work-history — Worker's accepted & completed employment history derived from applications, jobs & attendance
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const applications = await JobApplication.find({
        workerId: req.user.id,
        stage: 'hired',
      }).sort({ acceptedAt: -1, updatedAt: -1 })

      if (!applications.length) {
        return res.status(200).json({
          records: [],
          summary: {
            totalJobs: 0,
            ongoingJobs: 0,
            completedJobs: 0,
            totalWorkingDays: 0,
            presentDays: 0,
            absentDays: 0,
            halfDays: 0,
            totalHours: 0,
            overallAttendanceRate: 0,
          },
        })
      }

      const jobIds = [...new Set(applications.map((a) => String(a.jobId)))]
      const employerIds = [...new Set(applications.map((a) => String(a.employerId)))]

      const [jobs, employerProfiles, attendanceDocs] = await Promise.all([
        Job.find({ _id: { $in: jobIds } }),
        EmployerProfile.find({ userId: { $in: employerIds } }),
        Attendance.find({ workerId: req.user.id, jobId: { $in: jobIds } }).sort({ workDate: -1 }),
      ])

      const jobMap = new Map(jobs.map((j) => [String(j._id), j]))
      const employerMap = new Map(employerProfiles.map((e) => [String(e.userId), e]))
      const attByJob = new Map()
      for (const att of attendanceDocs) {
        const jid = String(att.jobId)
        if (!attByJob.has(jid)) attByJob.set(jid, [])
        attByJob.get(jid).push(att)
      }

      const records = applications.map((app) => {
        const jid = String(app.jobId)
        const job = jobMap.get(jid)
        const ep = employerMap.get(String(app.employerId))
        const jobAttendance = attByJob.get(jid) || []
        const attSummary = summarizeAttendance(jobAttendance)

        const sortedDates = jobAttendance.map((a) => a.date).sort()
        const joiningDate = app.acceptedAt || app.updatedAt || app.createdAt
        const isCompleted = Boolean(app.completedAt || job?.status === 'closed')
        const completionDate = app.completedAt || (job?.status === 'closed' ? job.updatedAt : null)

        return {
          id: String(app._id),
          applicationId: String(app._id),
          jobId: jid,
          jobTitle: job?.title || 'Job assignment',
          category: job?.category || 'General',
          jobType: job?.jobType || 'daily',
          area: job?.area || '',
          district: job?.district || ep?.district || 'Jaipur',
          wage: job?.wage ?? 0,
          duration: job?.duration || '',
          shift: job?.shift || '',
          jobStatus: job?.status || 'closed',
          employer: {
            id: String(app.employerId),
            name: ep?.company || job?.employerName || 'Employer',
            businessType: ep?.businessType || '',
            verified: Boolean(ep?.verified || job?.employerVerified),
          },
          joiningDate,
          completionDate,
          isCompleted,
          remarks: app.remarks || '',
          attendanceSummary: {
            totalWorkingDays: attSummary.totalDays,
            presentDays: attSummary.presentDays,
            absentDays: attSummary.absentDays,
            halfDays: attSummary.halfDays,
            totalHours: attSummary.totalHours,
            attendanceRate: attSummary.attendanceRate,
            firstDate: sortedDates[0] || null,
            lastDate: sortedDates[sortedDates.length - 1] || null,
          },
        }
      })

      const totalAttendance = summarizeAttendance(attendanceDocs)
      const completedJobs = records.filter((r) => r.isCompleted).length

      res.status(200).json({
        records,
        summary: {
          totalJobs: records.length,
          ongoingJobs: records.length - completedJobs,
          completedJobs,
          totalWorkingDays: totalAttendance.totalDays,
          presentDays: totalAttendance.presentDays,
          absentDays: totalAttendance.absentDays,
          halfDays: totalAttendance.halfDays,
          totalHours: totalAttendance.totalHours,
          overallAttendanceRate: totalAttendance.attendanceRate,
        },
      })
    }),
  )

  // GET /api/work-history/:applicationId — Detailed work history & attendance log for one employment record
  router.get(
    '/:applicationId',
    asyncHandler(async (req, res) => {
      const appId = assertObjectId(req.params.applicationId, 'WORK_HISTORY_NOT_FOUND', 'Work history record not found.')
      const app = await JobApplication.findOne({ _id: appId, workerId: req.user.id, stage: 'hired' })
      if (!app) throw new AppError(404, 'WORK_HISTORY_NOT_FOUND', 'Work history record not found.')

      const [job, ep, attendanceDocs] = await Promise.all([
        Job.findById(app.jobId),
        EmployerProfile.findOne({ userId: app.employerId }),
        Attendance.find({ workerId: req.user.id, jobId: app.jobId }).sort({ workDate: -1 }),
      ])

      const attSummary = summarizeAttendance(attendanceDocs)
      const isCompleted = Boolean(app.completedAt || job?.status === 'closed')

      res.status(200).json({
        record: {
          id: String(app._id),
          applicationId: String(app._id),
          jobId: String(app.jobId),
          jobTitle: job?.title || 'Job assignment',
          category: job?.category || 'General',
          jobType: job?.jobType || 'daily',
          area: job?.area || '',
          district: job?.district || ep?.district || 'Jaipur',
          wage: job?.wage ?? 0,
          duration: job?.duration || '',
          shift: job?.shift || '',
          jobStatus: job?.status || 'closed',
          employer: {
            id: String(app.employerId),
            name: ep?.company || job?.employerName || 'Employer',
            businessType: ep?.businessType || '',
            verified: Boolean(ep?.verified || job?.employerVerified),
          },
          joiningDate: app.acceptedAt || app.updatedAt || app.createdAt,
          completionDate: app.completedAt || (job?.status === 'closed' ? job.updatedAt : null),
          isCompleted,
          remarks: app.remarks || '',
          attendanceSummary: {
            totalWorkingDays: attSummary.totalDays,
            presentDays: attSummary.presentDays,
            absentDays: attSummary.absentDays,
            halfDays: attSummary.halfDays,
            totalHours: attSummary.totalHours,
            attendanceRate: attSummary.attendanceRate,
          },
        },
        attendance: attendanceDocs.map((a) => serializeAttendance(a)),
      })
    }),
  )

  return router
}
