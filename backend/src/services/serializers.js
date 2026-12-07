import { formatDisplayPhone } from '../utils/normalize.js'

export function serializeUser(userDoc, profileDoc = null) {
  const base = {
    id: String(userDoc._id),
    name: userDoc.name,
    role: userDoc.role,
    phone: formatDisplayPhone(userDoc.phone),
    ...(userDoc.email ? { email: userDoc.email } : {}),
    district: userDoc.district || 'Jaipur',
    verified: Boolean(userDoc.verified),
    phoneVerified: Boolean(userDoc.phoneVerified),
    status: userDoc.status,
    createdAt: userDoc.createdAt,
  }

  if (userDoc.role === 'worker') {
    return {
      ...base,
      ...(profileDoc
        ? {
            skill: profileDoc.primarySkill,
            primarySkill: profileDoc.primarySkill,
            workerId: profileDoc.workerId,
            experience: profileDoc.experience,
            available: profileDoc.available,
            expectedWage: profileDoc.expectedWage,
          }
        : {}),
    }
  }

  if (userDoc.role === 'employer') {
    return {
      ...base,
      contractor: Boolean(profileDoc?.contractor ?? userDoc.contractor),
      ...(profileDoc
        ? {
            company: profileDoc.company,
            businessType: profileDoc.businessType,
            gstin: profileDoc.gstin,
            verifiedPlus: Boolean(profileDoc.verifiedPlus),
          }
        : {}),
    }
  }

  if (userDoc.role === 'admin') {
    return {
      ...base,
      title: userDoc.title || 'Platform administrator',
    }
  }

  if (userDoc.role === 'panchayat') {
    return {
      ...base,
      title: userDoc.title || 'Sarpanch',
      panchayat: userDoc.panchayat || '',
    }
  }

  return base
}

export function serializeWorkerProfile(userDoc, profileDoc) {
  return {
    id: String(userDoc._id),
    userId: String(userDoc._id),
    workerId: profileDoc.workerId,
    name: userDoc.name,
    phone: formatDisplayPhone(userDoc.phone),
    email: userDoc.email || '',
    district: profileDoc.district || userDoc.district || 'Jaipur',
    area: profileDoc.area || '',
    primarySkill: profileDoc.primarySkill,
    skills: profileDoc.skills || [],
    experience: profileDoc.experience ?? 0,
    expectedWage: profileDoc.expectedWage ?? 600,
    languages: profileDoc.languages?.length ? profileDoc.languages : ['Hindi'],
    available: Boolean(profileDoc.available),
    availability: profileDoc.availability || {
      days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      shift: 'day',
      radiusKm: 15,
    },
    dob: profileDoc.dob || '',
    bloodGroup: profileDoc.bloodGroup || '',
    address: profileDoc.address || '',
    emergencyContact: profileDoc.emergencyContact || '',
    about: profileDoc.about || '',
    history: profileDoc.history || [],
    certificates: profileDoc.certificates || [],
    verification: profileDoc.verification || {
      phone: Boolean(userDoc.phoneVerified),
      aadhaar: false,
      skills: false,
      bank: false,
      police: 'none',
    },
    verified: Boolean(userDoc.verified),
    rating: profileDoc.rating ?? 0,
    reviews: profileDoc.reviews ?? 0,
    jobsDone: profileDoc.jobsDone ?? 0,
    ...(profileDoc.location?.coordinates?.length === 2 ? { location: profileDoc.location } : {}),
    joined: userDoc.createdAt,
  }
}

export function serializeEmployerProfile(userDoc, profileDoc) {
  return {
    id: String(userDoc._id),
    userId: String(userDoc._id),
    name: userDoc.name,
    company: profileDoc.company,
    contractor: Boolean(profileDoc.contractor),
    businessType: profileDoc.businessType || 'Builder / contractor',
    gstin: profileDoc.gstin || '',
    udyam: profileDoc.udyam || '',
    contactPerson: profileDoc.contactPerson || userDoc.name,
    phone: formatDisplayPhone(userDoc.phone),
    email: userDoc.email || '',
    district: profileDoc.district || userDoc.district || 'Jaipur',
    address: profileDoc.address || '',
    about: profileDoc.about || '',
    verification: profileDoc.verification || {
      phone: Boolean(userDoc.phoneVerified),
      gstin: false,
      udyam: false,
      address: false,
      licence: 'none',
    },
    verified: Boolean(profileDoc.verified || userDoc.verified),
    verifiedPlus: Boolean(profileDoc.verifiedPlus),
    joined: userDoc.createdAt,
  }
}

export function serializeDocument(doc) {
  return {
    id: String(doc._id),
    docType: doc.docType,
    originalName: doc.originalName,
    mimeType: doc.mimeType,
    size: doc.size,
    status: doc.status,
    reviewReason: doc.reviewReason || '',
    reviewedAt: doc.reviewedAt,
    createdAt: doc.createdAt,
  }
}

export function serializePublicWorkerVerification(userDoc, profileDoc) {
  return {
    workerId: profileDoc.workerId,
    name: userDoc.name,
    primarySkill: profileDoc.primarySkill,
    experience: profileDoc.experience ?? 0,
    district: profileDoc.district || userDoc.district || 'Jaipur',
    verified: Boolean(userDoc.verified),
    rating: profileDoc.rating ?? 0,
    reviews: profileDoc.reviews ?? 0,
    jobsDone: profileDoc.jobsDone ?? 0,
    verifiedCertificatesCount: (profileDoc.certificates || []).filter((c) => c.verified).length,
    verification: {
      phone: Boolean(profileDoc.verification?.phone),
      aadhaar: Boolean(profileDoc.verification?.aadhaar),
      skills: Boolean(profileDoc.verification?.skills),
      police: profileDoc.verification?.police === 'verified',
    },
  }
}
