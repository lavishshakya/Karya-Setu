import { PanchayatMember } from '../models/PanchayatMember.js'
import { AppError } from '../utils/errors.js'

/** A panchayat official's jurisdiction: their gram panchayat within their district. */
export function jurisdictionOf(user) {
  const panchayat = (user?.panchayat || '').trim()
  const district = (user?.district || '').trim()
  if (user?.role !== 'panchayat' || !panchayat || !district) {
    throw new AppError(403, 'NO_JURISDICTION', 'Your account is not linked to a gram panchayat.')
  }
  return { panchayat, district }
}

/** User ids of platform workers linked into this panchayat's village registry. */
export async function linkedWorkerIds(user) {
  const { panchayat, district } = jurisdictionOf(user)
  return PanchayatMember.find({ panchayat, district, linkedUserId: { $ne: null } }).distinct('linkedUserId')
}
