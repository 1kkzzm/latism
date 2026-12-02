/**
 * Teams: named lists of emails that a project can be shared with in one go. A team belongs to the
 * person who made it, who adds and removes people; the others can only leave. Projects keep the team
 * ids they are shared with (`ProjectMeta.teams`), so a change of membership applies to all of them.
 * Kept in memory (roles are worked out synchronously) and saved to `data/teams.json`.
 */
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { customAlphabet } from 'nanoid';
import { DATA_DIR } from './config.js';
import { HttpError } from './projects.js';

export interface Team {
  id: string;
  name: string;
  owner: string;
  /** Everyone else in the team, owner excluded. */
  members: string[];
  createdAt: string;
}

const MAX_TEAMS_PER_OWNER = 50;
const MAX_MEMBERS = 200;

const newId = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 10);
export const isTeamId = (id: string) => /^[a-z0-9]{10}$/.test(id);

const TEAMS_FILE = path.join(DATA_DIR, 'teams.json');
const teams: Map<string, Team> = (() => {
  try {
    if (existsSync(TEAMS_FILE)) {
      const parsed = JSON.parse(readFileSync(TEAMS_FILE, 'utf8')) as { teams?: Team[] };
      return new Map((parsed.teams ?? []).map((t) => [t.id, t]));
    }
  } catch (err) {
    console.error('[teams] Could not read teams.json, starting empty:', err);
  }
  return new Map();
})();

let saving: Promise<void> = Promise.resolve();
function save(): Promise<void> {
  const data = JSON.stringify({ teams: [...teams.values()] }, null, 2);
  saving = saving.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${TEAMS_FILE}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, TEAMS_FILE);
    } catch (err) {
      console.error('[teams] Could not save teams.json:', err);
    }
  });
  return saving;
}

export const getTeam = (id: string): Team | undefined => teams.get(id);
export const inTeam = (team: Team, email: string) => team.owner === email || team.members.includes(email);

/** The teams someone owns or belongs to, by name. */
export function teamsOf(email: string): Team[] {
  return [...teams.values()].filter((t) => inTeam(t, email)).sort((a, b) => a.name.localeCompare(b.name));
}

/** The team, if it exists and `email` is in it; otherwise 404, so team ids cannot be probed. */
export function teamFor(id: string, email: string): Team {
  const team = teams.get(id);
  if (!team || !inTeam(team, email)) throw new HttpError(404, 'Team not found');
  return team;
}

function cleanName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40).trim() : '';
  if (!name) throw new HttpError(400, 'Please enter a team name');
  return name;
}

export async function createTeam(owner: string, name: unknown): Promise<Team> {
  if ([...teams.values()].filter((t) => t.owner === owner).length >= MAX_TEAMS_PER_OWNER) {
    throw new HttpError(400, `You can own at most ${MAX_TEAMS_PER_OWNER} teams`);
  }
  const team: Team = { id: newId(), name: cleanName(name), owner, members: [], createdAt: new Date().toISOString() };
  teams.set(team.id, team);
  await save();
  return team;
}

export async function renameTeam(team: Team, name: unknown): Promise<Team> {
  team.name = cleanName(name);
  await save();
  return team;
}

export async function addTeamMember(team: Team, email: string): Promise<Team> {
  if (email === team.owner || team.members.includes(email)) throw new HttpError(400, 'That person is already in the team');
  if (team.members.length >= MAX_MEMBERS) throw new HttpError(400, `A team can have at most ${MAX_MEMBERS} people`);
  team.members = [...team.members, email].sort();
  await save();
  return team;
}

export async function removeTeamMember(team: Team, email: string): Promise<Team> {
  if (email === team.owner) throw new HttpError(400, 'The owner cannot leave the team. Delete it instead.');
  team.members = team.members.filter((m) => m !== email);
  await save();
  return team;
}

export async function deleteTeam(team: Team): Promise<void> {
  teams.delete(team.id);
  await save();
}
