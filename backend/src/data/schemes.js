// Government welfare scheme catalog used by the Panchayat portal.
// `rules` drive the eligibility checker; keep them in sync with client/src/data/panchayat.js.

export const SCHEMES = [
  {
    id: 'eshram',
    short: 'e-Shram',
    name: 'e-Shram registration',
    category: 'Social security',
    ministry: 'Ministry of Labour & Employment',
    benefit: 'National database of unorganised workers. The e-Shram (UAN) card is the gateway to most welfare schemes.',
    eligibility: ['Age 16–59', 'Unorganised sector worker', 'Not an EPFO / ESIC member'],
    rules: { minAge: 16, maxAge: 59 },
  },
  {
    id: 'pmsym',
    short: 'PM-SYM',
    name: 'Pradhan Mantri Shram Yogi Maan-dhan',
    category: 'Pension',
    ministry: 'Ministry of Labour & Employment',
    benefit: 'Assured pension of ₹3,000 a month after age 60, with a matching contribution from the government.',
    eligibility: ['Age 18–40', 'Monthly income up to ₹15,000', 'Unorganised sector worker'],
    rules: { minAge: 18, maxAge: 40, maxIncome: 15000 },
  },
  {
    id: 'apy',
    short: 'APY',
    name: 'Atal Pension Yojana',
    category: 'Pension',
    ministry: 'Ministry of Finance',
    benefit: 'Guaranteed pension of ₹1,000 to ₹5,000 a month after 60, depending on your contribution.',
    eligibility: ['Age 18–40', 'Savings bank account', 'Not an income-tax payer'],
    rules: { minAge: 18, maxAge: 40 },
  },
  {
    id: 'pmjay',
    short: 'PM-JAY',
    name: 'Ayushman Bharat PM-JAY',
    category: 'Health',
    ministry: 'Ministry of Health & Family Welfare',
    benefit: 'Health cover of up to ₹5 lakh per family per year for hospital treatment at empanelled hospitals.',
    eligibility: ['Eligible household as per SECC data', 'All senior citizens aged 70+'],
    rules: { maxIncome: 12000 },
  },
  {
    id: 'pmsby',
    short: 'PMSBY',
    name: 'Pradhan Mantri Suraksha Bima Yojana',
    category: 'Insurance',
    ministry: 'Ministry of Finance',
    benefit: 'Accidental death and disability cover of up to ₹2 lakh for a small yearly premium.',
    eligibility: ['Age 18–70', 'Savings bank account'],
    rules: { minAge: 18, maxAge: 70 },
  },
  {
    id: 'pmjjby',
    short: 'PMJJBY',
    name: 'Pradhan Mantri Jeevan Jyoti Bima Yojana',
    category: 'Insurance',
    ministry: 'Ministry of Finance',
    benefit: 'Life cover of ₹2 lakh, renewed every year through your bank account.',
    eligibility: ['Age 18–50', 'Savings bank account'],
    rules: { minAge: 18, maxAge: 50 },
  },
  {
    id: 'mgnrega',
    short: 'MGNREGA',
    name: 'Mahatma Gandhi NREGA',
    category: 'Employment',
    ministry: 'Ministry of Rural Development',
    benefit: 'Up to 100 days of guaranteed wage employment per rural household in a financial year.',
    eligibility: ['Rural household', 'Adult members willing to do unskilled manual work'],
    rules: { minAge: 18 },
  },
  {
    id: 'bocw',
    short: 'BOCW',
    name: 'Construction Workers Welfare Board',
    category: 'Social security',
    ministry: 'State welfare board',
    benefit:
      'Registered construction workers can get education aid, maternity benefit, tool kits and accident assistance.',
    eligibility: ['Age 18–60', '90+ days of construction work in the last year'],
    rules: {
      minAge: 18,
      maxAge: 60,
      skills: ['Mason', 'Helper', 'Carpenter', 'Painter', 'Tile fitter', 'Plumber', 'Electrician', 'Welder'],
    },
  },
  {
    id: 'pmkvy',
    short: 'PMKVY',
    name: 'Pradhan Mantri Kaushal Vikas Yojana 4.0',
    category: 'Skilling',
    ministry: 'Ministry of Skill Development',
    benefit: 'Free short-term skill training, Recognition of Prior Learning (RPL) and a government certificate.',
    eligibility: ['Age 15 and above', 'Indian citizen'],
    rules: { minAge: 15 },
  },
  {
    id: 'vishwakarma',
    short: 'PM Vishwakarma',
    name: 'PM Vishwakarma',
    category: 'Skilling',
    ministry: 'Ministry of MSME',
    benefit: 'Recognition, skill upgrading, toolkit support and collateral-free credit for traditional artisans.',
    eligibility: ['Artisan in one of 18 listed trades (e.g. carpenter, mason, tailor)', 'Age 18+'],
    rules: { minAge: 18, skills: ['Carpenter', 'Mason', 'Tailor'] },
  },
]

export const SCHEME_IDS = new Set(SCHEMES.map((s) => s.id))
export const schemeById = (id) => SCHEMES.find((s) => s.id === id) ?? null

/** Returns the reasons a person fails a scheme's rules; an empty list means eligible. */
export function ineligibilityReasons(scheme, { age, income, skill }) {
  const { rules } = scheme
  const reasons = []
  if (rules.minAge && age < rules.minAge) reasons.push(`Minimum age is ${rules.minAge}`)
  if (rules.maxAge && age > rules.maxAge) reasons.push(`Maximum age is ${rules.maxAge}`)
  if (rules.maxIncome && income > rules.maxIncome) {
    reasons.push(`Monthly income must be ₹${rules.maxIncome.toLocaleString('en-IN')} or less`)
  }
  if (rules.skills && !rules.skills.includes(skill)) reasons.push(`Only for ${rules.skills.join(', ')}`)
  return reasons
}

export function eligibleSchemes(person) {
  return SCHEMES.filter((s) => ineligibilityReasons(s, person).length === 0)
}
