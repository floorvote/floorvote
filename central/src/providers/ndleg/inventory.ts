import type { FieldInventory } from '../sdk'
import type { NdFiles } from './client'

/**
 * Every field of the API's files, and what the provider does with each. The
 * mapping test checks recorded rows against it, so a field the Legislative
 * Assembly adds fails the test until someone decides what to do with it. The
 * record central stores holds only the mapped fields (map.ts).
 */
const NAMED = 'The members file has it, by id.'
const ACTION_HAS_IT = 'The roll call\'s own row has it.'

export const inventory: Readonly<Record<keyof NdFiles, FieldInventory>> = {
  bills: {
    'name': 'mapped',
    'number': { ignored: 'The name again, without its letters.' },
    'summary': 'mapped',
    'title': 'mapped',
    'chamber': { ignored: 'Its number starts with its chamber.' },
    'session_id': 'mapped',
    'session_name': { ignored: 'The list of assemblies has it.' },
    'url': 'mapped',
    'versions_url': { ignored: 'A tab of the bill\'s page, which the bill links to.' },
    'actions_url': { ignored: 'A tab of the bill\'s page, which the bill links to.' },
    'video_url': { extra: 'video' },
    'hearing_url': { ignored: 'A tab of the bill\'s page, which the bill links to.' },
    'testimony_url': { extra: 'testimony' },
    'current_status': { ignored: 'How the bill ended, with little of where it is before that. The status is read from its actions.' },
    'last_action': { ignored: 'The last of the actions.' },
    'passed': { ignored: 'The actions say so, by chamber.' },
    'agency': { extra: 'agency' },
    'sponsors[].id': 'mapped',
    'sponsors[].name': 'mapped',
    'sponsors[].type': 'mapped',
    'sponsors[].chamber': 'mapped',
    'sponsors[].primary': 'mapped',
    'actions[].id': { ignored: 'Not always in the order the actions came.' },
    'actions[].description': 'mapped',
    'actions[].date': 'mapped',
    'actions[].category': 'mapped',
    'actions[].chamber': 'mapped',
    'actions[].bill_version': 'mapped',
    'actions[].roll_call.id': 'mapped',
    'actions[].roll_call': { ignored: ACTION_HAS_IT },
    'versions[].lc_number': 'mapped',
    'versions[].description': 'mapped',
    'versions[].document_url': 'mapped',
    'hearings[].id': 'mapped',
    'hearings[].description': { ignored: 'The bill\'s title again.' },
    'hearings[].type': 'mapped',
    'hearings[].date': 'mapped',
    'hearings[].committee.id': { ignored: 'New with each assembly, so a committee is known by its name.' },
    'hearings[].committee.name': 'mapped',
    'hearings[].room': 'mapped',
  },
  roll_call: {
    'id': 'mapped',
    'session_id': { ignored: 'The bill has it.' },
    'bill': 'mapped',
    'bill_version': { ignored: 'The action it belongs to names the version.' },
    'chamber': 'mapped',
    'date': 'mapped',
    'description': 'mapped',
    'division': 'mapped',
    'passed': 'mapped',
    'total_yeas': 'mapped',
    'total_nays': 'mapped',
    'total_absent': 'mapped',
    'member_votes[].member_id': 'mapped',
    'member_votes[].name': { ignored: NAMED },
    'member_votes[].vote': 'mapped',
  },
  members: {
    id: 'mapped',
    name: 'mapped',
    salutation: { ignored: 'The chamber says it.' },
    chamber: 'mapped',
    party: 'mapped',
    district: 'mapped',
    url: 'mapped',
    active: { ignored: 'Whether they still serve. Their sponsorships and votes stay theirs.' },
  },
}
