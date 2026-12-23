import type { FieldInventory } from '../sdk'
import type { CtFile } from './client'

/**
 * Every column of the files the provider reads, and what it does with each.
 * The mapping test checks recorded rows against it, so a column the General
 * Assembly adds fails the test until someone decides what to do with it. The
 * record central stores holds only the mapped columns (map.ts).
 */
const HISTORY_HAS_IT = 'The history says it, with its date.'
const PRIVATE = 'A legislator\'s own details, which central never keeps.'

export const inventory: Readonly<Record<CtFile, FieldInventory>> = {
  bill_info: {
    bill_num: 'mapped',
    lco_num: { extra: 'lco' },
    sess_year: 'mapped',
    sess_num: { ignored: 'The session\'s number, 193 for 2026. The session is keyed by its year.' },
    type_code: { ignored: 'How it began ("RB", a raised bill), which its first text is named for.' },
    bill_title: 'mapped',
    stmt_purp: 'mapped',
    emergency_cert: { ignored: HISTORY_HAS_IT },
    raised: { ignored: 'How it began, which its first text is named for.' },
    proposed: { ignored: 'How it began, which its first text is named for.' },
    sub_bill: { ignored: 'Whether a committee substituted it, which its texts are named for.' },
    nomination: { ignored: 'Its title says so.' },
    num_pages: { ignored: 'The length of the first text.' },
    house_cal_num: { ignored: HISTORY_HAS_IT },
    senate_cal_num: { ignored: HISTORY_HAS_IT },
    filed_date: 'mapped',
    readinto_floor: { ignored: 'The day of its first referral, which the history has.' },
    petition_num: { ignored: 'Empty on every bill of 2026.' },
    pasa_num: { extra: 'act' },
    pasa_type: { extra: 'act' },
    senate_amd: { ignored: HISTORY_HAS_IT },
    house_amd: { ignored: HISTORY_HAS_IT },
  },
  bill_history: {
    sess_year: 'mapped', bill_num: 'mapped', act_desc: 'mapped', act_date: 'mapped', qual1: 'mapped', qual2: 'mapped', sort_order: 'mapped',
  },
  bill_description: { bill_num: 'mapped', revision: 'mapped', description: 'mapped' },
  comm_ref: { bill_num: 'mapped', sess_year: 'mapped', comm_code: 'mapped', comm_ref_dt: 'mapped' },
  introducer: { bill_num: 'mapped', sess_year: 'mapped', intro_code: 'mapped', intro_type: 'mapped', sort_order: 'mapped' },
  subject: { sess_year: 'mapped', bill_num: 'mapped', subj_desc: 'mapped' },
  committee: {
    comm_code: 'mapped',
    comm_name: 'mapped',
    comm_desc: { ignored: 'What the committee covers, and its address.' },
    active_flag: { ignored: '1 on every committee.' },
    comm_type: { ignored: '1 on every committee.' },
    leg_building: { ignored: 'The committee\'s office.' },
    leg_room_num: { ignored: 'The committee\'s office.' },
    leg_phone: { ignored: 'The committee\'s office.' },
  },
  LegislatorDatabase: {
    'dist': 'mapped',
    'office code': 'mapped',
    'district number': { ignored: 'The district again, as "1st".' },
    'designator code': { ignored: 'A code the file doesn\'t explain.' },
    'first name': 'mapped',
    'middle initial': 'mapped',
    'last name': 'mapped',
    'suffix': 'mapped',
    'commonly used name': { ignored: 'The first name again.' },
    'home street address': { ignored: PRIVATE },
    'home city': { ignored: PRIVATE },
    'home state': { ignored: PRIVATE },
    'home zip code': { ignored: PRIVATE },
    'home phone': { ignored: PRIVATE },
    'capitol street address': { ignored: 'The office.' },
    'capitol city': { ignored: 'The office.' },
    'capitol phone': { ignored: 'The office.' },
    'room': { ignored: 'The office.' },
    'room number': { ignored: 'The office.' },
    'committees chaired': { ignored: 'Committee rosters aren\'t kept.' },
    'committees vice chaired': { ignored: 'Committee rosters aren\'t kept.' },
    'ranking member': { ignored: 'Committee rosters aren\'t kept.' },
    'committee member1': { ignored: 'Committee rosters aren\'t kept.' },
    'senator/representative': { ignored: 'The house, which the office code gives.' },
    'party': 'mapped',
    'title': { ignored: 'A leadership title.' },
    'gender': { ignored: PRIVATE },
    'business phone': { ignored: PRIVATE },
    'email': { ignored: PRIVATE },
    'fax': { ignored: PRIVATE },
    'prison': { ignored: 'A count of prisons in the district.' },
    'URL': 'mapped',
    'committee codes': { ignored: 'Committee rosters aren\'t kept.' },
  },
}
