import { Router } from 'express'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { serializePublicWorkerVerification } from '../services/serializers.js'
import { AppError, asyncHandler } from '../utils/errors.js'

export function createVerifyRouter() {
  const router = Router()

  router.get(
    '/:workerId',
    asyncHandler(async (req, res) => {
      const workerId = String(req.params.workerId || '').trim()
      if (!workerId || workerId.length > 64) {
        throw new AppError(404, 'WORKER_NOT_FOUND', 'Worker ID not found.')
      }

      const profile = await WorkerProfile.findOne({ workerId })
      if (!profile) {
        throw new AppError(404, 'WORKER_NOT_FOUND', 'Worker ID not found.')
      }

      const user = await User.findById(profile.userId)
      if (!user || user.status === 'suspended') {
        throw new AppError(404, 'WORKER_NOT_FOUND', 'Worker ID not found.')
      }

      res.status(200).json({
        worker: serializePublicWorkerVerification(user, profile),
      })
    }),
  )

  return router
}
