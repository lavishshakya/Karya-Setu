// Server-side job intelligence: geolocation math, Hindi/Hinglish search tokens,
// fraud detection, personalized job recommendations, and serializer.

const SKILL_BASE_WAGE = {
  Mason: 700,
  Carpenter: 760,
  Electrician: 820,
  Plumber: 780,
  Painter: 650,
  Welder: 800,
  'Tile fitter': 740,
  Helper: 460,
  'Farm worker': 420,
  Driver: 700,
  Cook: 600,
  Housekeeping: 480,
  'Security guard': 520,
  Tailor: 560,
  Loader: 500,
}

const RED_FLAGS = [
  ['registration fee', 30, 'Asks workers to pay a registration fee'],
  ['security deposit', 30, 'Asks for a security deposit'],
  ['processing fee', 30, 'Asks for a processing fee'],
  ['pay to apply', 30, 'Asks workers to pay to apply'],
  ['whatsapp only', 12, 'Contact only over WhatsApp'],
  ['dubai', 10, 'Overseas job promise'],
  ['abroad', 10, 'Overseas job promise'],
]

const HINDI_TO_ENGLISH = {
  राजमिस्त्री: 'mason',
  मिस्त्री: 'mason',
  mistri: 'mason',
  बढ़ई: 'carpenter',
  बढई: 'carpenter',
  कारपेंटर: 'carpenter',
  बिजली: 'electrician',
  इलेक्ट्रीशियन: 'electrician',
  प्लंबर: 'plumber',
  पेंटर: 'painter',
  वेल्डर: 'welder',
  टाइल: 'tile',
  हेल्पर: 'helper',
  मज़दूर: 'helper',
  मजदूर: 'helper',
  खेत: 'farm',
  ड्राइवर: 'driver',
  रसोइया: 'cook',
  गार्ड: 'security',
  दर्जी: 'tailor',
  जयपुर: 'jaipur',
  सांगानेर: 'sanganer',
  मानसरोवर: 'mansarovar',
  जगतपुरा: 'jagatpura',
}

const STOPWORDS = new Set([
  'मुझे', 'पास', 'में', 'का', 'की', 'के', 'काम', 'चाहिए', 'है', 'कोई', 'नौकरी', 'आसपास',
  'job', 'jobs', 'work', 'near', 'me', 'nearby', 'find', 'for', 'a', 'an', 'the', 'in', 'i', 'want', 'need',
  'kaam', 'chahiye', 'mujhe', 'paas', 'mein', 'ka',
])

export function extractSearchTokens(query) {
  if (!query || typeof query !== 'string') return []
  return query
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => HINDI_TO_ENGLISH[word] ?? word)
    .filter((word) => !STOPWORDS.has(word))
    .slice(0, 8)
}

export function parseExperienceYears(experienceText) {
  if (typeof experienceText === 'number' && Number.isFinite(experienceText)) {
    return Math.max(0, Math.min(50, experienceText))
  }
  const match = String(experienceText || '').match(/\d+/)
  return match ? Math.min(50, Number.parseInt(match[0], 10)) : 0
}

export function haversineKm(a, b) {
  if (!a || !b || !Number.isFinite(a.lat) || !Number.isFinite(a.lng) || !Number.isFinite(b.lat) || !Number.isFinite(b.lng)) {
    return null
  }
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}

export function coordsToLatLng(location) {
  if (Array.isArray(location?.coordinates) && location.coordinates.length === 2) {
    return { lat: location.coordinates[1], lng: location.coordinates[0] }
  }
  if (Number.isFinite(location?.lat) && Number.isFinite(location?.lng)) {
    return { lat: location.lat, lng: location.lng }
  }
  return null
}

export function assessJobPosting({ title = '', description = '', category = '', wage = 0, employerVerified = false }) {
  const text = `${title} ${description}`.toLowerCase()
  const reasons = []
  let risk = 4

  for (const [term, weight, reason] of RED_FLAGS) {
    if (text.includes(term) && !reasons.includes(reason)) {
      risk += weight
      reasons.push(reason)
    }
  }

  const base = SKILL_BASE_WAGE[category]
  if (base && wage > base * 1.8) {
    risk += 25
    reasons.push(`Wage is ${(wage / base).toFixed(1)}× the regional average`)
  }
  if (!employerVerified) {
    risk += 14
    reasons.push('Employer not verified yet')
  }
  if (description.trim().length < 50) {
    risk += 8
    reasons.push('Very short job description')
  }

  risk = Math.min(98, risk)
  return {
    risk,
    level: risk >= 60 ? 'high' : risk >= 25 ? 'medium' : 'low',
    reasons,
  }
}

function shiftMatchesPreference(jobShift = '', preferredShift = 'flexible') {
  if (!preferredShift || preferredShift === 'flexible') return true
  const s = jobShift.toLowerCase()
  if (preferredShift === 'night') return s.includes('night') || s.includes('rotational')
  if (preferredShift === 'day') return !s.includes('night')
  return true
}

/**
 * Personalized job match score (0–99) + explainable reasons based on worker profile:
 * skills, primarySkill, experience, expectedWage, availability (shift & radiusKm), and location/district.
 */
export function scoreJobForWorker(workerProfile, job, originOverride = null) {
  const jobSkills = Array.isArray(job.skills) && job.skills.length ? job.skills : [job.category]
  const workerSkills = Array.isArray(workerProfile?.skills) ? workerProfile.skills : []
  const skillMap = new Map(workerSkills.map((s) => [s.name.toLowerCase(), s.level ?? 60]))

  const matchedSkills = jobSkills.filter(
    (s) => skillMap.has(s.toLowerCase()) || s.toLowerCase() === (workerProfile?.primarySkill || '').toLowerCase(),
  )
  const skillFit = matchedSkills.length / jobSkills.length
  const primaryMatch =
    (job.category || '').toLowerCase() === (workerProfile?.primarySkill || '').toLowerCase() ||
    jobSkills.some((s) => s.toLowerCase() === (workerProfile?.primarySkill || '').toLowerCase())
      ? 1
      : 0

  const workerOrigin = originOverride || coordsToLatLng(workerProfile?.location)
  const jobCoords = coordsToLatLng(job.location)
  const distanceKm = workerOrigin && jobCoords ? haversineKm(workerOrigin, jobCoords) : null
  const preferredRadius = workerProfile?.availability?.radiusKm || 30

  let nearScore = 0.5
  if (distanceKm !== null) {
    nearScore = Math.max(0, 1 - distanceKm / Math.max(preferredRadius, 25))
  } else if (workerProfile?.area && job.area && workerProfile.area.toLowerCase() === job.area.toLowerCase()) {
    nearScore = 1
  } else if (workerProfile?.district && job.district && workerProfile.district.toLowerCase() === job.district.toLowerCase()) {
    nearScore = 0.7
  }

  const expectedWage = Math.max(100, workerProfile?.expectedWage || 600)
  const payScore = Math.min(1, job.wage / expectedWage)

  const workerExp = workerProfile?.experience ?? 0
  const reqExp = job.experienceYears ?? parseExperienceYears(job.experience)
  const expScore = reqExp === 0 || workerExp >= reqExp ? 1 : Math.max(0.25, workerExp / reqExp)

  const shiftOk = shiftMatchesPreference(job.shift, workerProfile?.availability?.shift)
  const prefScore = 0.6 * expScore + 0.4 * (shiftOk ? 1 : 0.2)

  const trustScore = job.employerVerified ? 1 : 0.2

  const raw = 100 * (0.3 * skillFit + 0.2 * primaryMatch + 0.2 * nearScore + 0.15 * payScore + 0.1 * prefScore + 0.05 * trustScore)
  const score = Math.min(99, Math.max(1, Math.round(raw)))

  const reasons = []
  if (matchedSkills.length) {
    reasons.push(`Matches your ${matchedSkills.join(' & ')} skill${matchedSkills.length > 1 ? 's' : ''}`)
  } else if (primaryMatch) {
    reasons.push(`Matches your ${workerProfile.primarySkill} profile`)
  }
  if (distanceKm !== null && distanceKm <= preferredRadius) {
    reasons.push(`Only ${distanceKm.toFixed(1)} km away`)
  } else if (workerProfile?.district && job.district && workerProfile.district.toLowerCase() === job.district.toLowerCase()) {
    reasons.push(`In your district (${job.district})`)
  }
  if (job.wage > expectedWage) {
    reasons.push(`₹${job.wage - expectedWage} above your expected wage`)
  } else if (job.wage === expectedWage) {
    reasons.push('Meets your expected wage')
  }
  if (workerExp >= reqExp && reqExp > 0) {
    reasons.push(`Fits your ${workerExp} yrs experience`)
  }
  if (shiftOk && workerProfile?.availability?.shift && workerProfile.availability.shift !== 'flexible') {
    reasons.push(`Fits your ${workerProfile.availability.shift} shift preference`)
  }
  if (job.employerVerified) {
    reasons.push('Verified employer')
  }

  return { score, distance: distanceKm, reasons }
}

export function serializeJob(job, extras = {}) {
  const coords = coordsToLatLng(job.location) || { lat: 26.8549, lng: 75.8243 }
  const distanceKm =
    extras.distanceKm !== undefined
      ? extras.distanceKm
      : typeof job.distanceMeters === 'number'
        ? Math.round((job.distanceMeters / 1000) * 10) / 10
        : undefined

  return {
    id: String(job._id),
    title: job.title,
    category: job.category,
    jobType: job.jobType || 'daily',
    description: job.description,
    employer: {
      id: String(job.employerId),
      name: job.employerName,
      verified: Boolean(job.employerVerified),
      rating: job.employerRating ?? 4.5,
    },
    area: job.area,
    district: job.district,
    location: coords,
    wage: job.wage,
    duration: job.duration,
    shift: job.shift,
    startDate: job.startDate,
    workersNeeded: job.workersNeeded,
    hired: job.hired ?? 0,
    applicants: job.applicantsCount ?? 0,
    skills: job.skills || [],
    experience: job.experience || 'Any',
    perks: job.perks || [],
    status: job.status,
    urgent: Boolean(job.urgent),
    fraud: job.fraud || { risk: 4, level: 'low', reasons: [] },
    postedAt: job.postedAt || job.createdAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(distanceKm !== undefined && distanceKm !== null ? { distanceKm } : {}),
    ...(extras.match ? { match: extras.match } : {}),
    ...(extras.hasApplied !== undefined ? { hasApplied: Boolean(extras.hasApplied) } : {}),
  }
}
