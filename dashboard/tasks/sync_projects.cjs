/* Refresh Kickstarter campaign snapshots and move completed campaigns out of
 * the site's Live section. Uses only public Kickstarter widget cards. */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const projectsPath = path.join(root, 'projects', 'data', 'projects.json');
const statsPath = path.join(root, 'projects', 'data', 'campaign-stats.json');
const logPath = path.join(__dirname, 'project-sync.log');
const lockPath = path.join(__dirname, 'project-sync.lock');
const allowedHosts = new Set(['kickstarter.com', 'www.kickstarter.com']);
const knownStates = new Set(['live', 'successful', 'failed', 'canceled', 'suspended']);
const maxBytes = 2_000_000;

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  fs.appendFileSync(logPath, line, 'utf8');
  process.stdout.write(line);
}

function normalizeCampaignUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname) || url.username || url.password || url.port
        || !/^\/projects\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return null;
    return `https://www.kickstarter.com${url.pathname.replace(/\/$/, '')}`;
  } catch { return null; }
}

function atomicWrite(filePath, value) {
  const temporary = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, filePath);
}

function decodeHtmlEntities(value) {
  return value.replace(/&(?:quot|amp|lt|gt|apos|#39|#\d+|#x[\da-f]+);/gi, (entity) => {
    const named = { '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&apos;': "'", '&#39;': "'" };
    const key = entity.toLowerCase();
    if (named[key] !== undefined) return named[key];
    const numeric = key.startsWith('&#x') ? Number.parseInt(key.slice(3, -1), 16) : Number.parseInt(key.slice(2, -1), 10);
    return Number.isFinite(numeric) ? String.fromCodePoint(numeric) : entity;
  });
}

async function fetchWidget(url) {
  let target = `${url}/widget/card.html`;
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const parsed = new URL(target);
    if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname)) throw new Error('Widget redirected outside Kickstarter.');
    const response = await fetch(parsed, { signal: AbortSignal.timeout(20_000), redirect: 'manual', headers: { accept: 'text/html' } });
    if (response.status >= 300 && response.status < 400) {
      if (redirects === 3) throw new Error('Too many widget redirects.');
      const location = response.headers.get('location');
      if (!location) throw new Error('Widget redirect omitted its destination.');
      target = new URL(location, parsed).href;
      continue;
    }
    if (!response.ok || !String(response.headers.get('content-type')).includes('text/html')) throw new Error(`Widget returned HTTP ${response.status}.`);
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > maxBytes) throw new Error('Widget response was too large.');
    return body.toString('utf8');
  }
  throw new Error('Could not fetch widget.');
}

function parseWidget(html, url) {
  const match = html.match(/\bwindow\.current_project\s*=\s*("(?:\\.|[^"\\])*"|\{[\s\S]*?\})\s*;/);
  if (!match) throw new Error('Widget did not include project data.');
  let project = match[1].startsWith('{') ? JSON.parse(decodeHtmlEntities(match[1])) : JSON.parse(match[1]);
  if (typeof project === 'string') project = JSON.parse(decodeHtmlEntities(project));
  if (!project || typeof project !== 'object') throw new Error('Widget project data was invalid.');
  const sourceUrl = normalizeCampaignUrl(project.urls?.web?.project);
  const projectId = Number(project.id);
  const backers = Number(project.backers_count);
  const goal = Number(project.goal);
  const pledged = Number(project.pledged);
  const deadline = Number(project.deadline);
  const state = project.state;
  if (sourceUrl !== url || !Number.isSafeInteger(projectId) || projectId <= 0
      || !Number.isSafeInteger(backers) || backers < 0 || !Number.isFinite(goal) || goal <= 0
      || !Number.isFinite(pledged) || pledged < 0 || !Number.isSafeInteger(deadline)
      || !knownStates.has(state)) throw new Error('Widget fields failed validation.');
  return {
    sourceUrl,
    sourceProjectId: projectId,
    fundingPercent: Math.floor((pledged * 100) / goal),
    backers,
    deadline: new Date(deadline * 1000).toISOString(),
    state,
    updatedAt: new Date().toISOString(),
  };
}

async function main() {
  let lock;
  try { lock = fs.openSync(lockPath, 'wx'); }
  catch (error) {
    if (error.code === 'EEXIST') {
      const age = Date.now() - fs.statSync(lockPath).mtimeMs;
      if (age > 30 * 60 * 1000) {
        fs.unlinkSync(lockPath);
        lock = fs.openSync(lockPath, 'wx');
      } else { log('Skipped; another refresh is already running.'); return; }
    } else throw error;
  }

  try {
    const source = JSON.parse(fs.readFileSync(projectsPath, 'utf8'));
    if (source.schemaVersion !== 1 || !Array.isArray(source.projects) || source.projects.length > 100) {
      throw new Error('Project list has an unsupported format.');
    }
    let previous = { schemaVersion: 1, campaigns: [] };
    if (fs.existsSync(statsPath)) {
      previous = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
      if (previous.schemaVersion !== 1 || !Array.isArray(previous.campaigns)) throw new Error('Campaign snapshot has an unsupported format.');
    }

    const activeProjects = source.projects.filter((project) => project.section === 'live');
    const urls = [...new Set(activeProjects.map((project) => normalizeCampaignUrl(project.link)).filter(Boolean))];
    const cached = new Map(previous.campaigns
      .filter((record) => record && urls.includes(record.sourceUrl))
      .map((record) => [record.sourceUrl, record]));
    const failures = [];
    let refreshed = 0;
    for (const url of urls) {
      try { cached.set(url, parseWidget(await fetchWidget(url), url)); refreshed += 1; }
      catch (error) { failures.push(`${url}: ${error.message}`); }
    }

    const now = Date.now();
    for (const project of activeProjects) {
      const url = normalizeCampaignUrl(project.link);
      const record = cached.get(url);
      if (record) {
        const remaining = Math.max(0, Date.parse(record.deadline) - now);
        project.fundingPercent = record.fundingPercent;
        project.backers = record.backers;
        project.daysRemaining = Math.floor(remaining / 86_400_000);
        project.updatedAt = record.updatedAt;
        const ended = record.state !== 'live' || remaining <= 0;
        project.status = ended ? 'Campaign ended' : 'Live on Kickstarter';
        if (ended) {
          project.section = 'ended';
          project.endedAt ??= new Date(now).toISOString();
        }
      }
    }

    if (refreshed || !urls.length) {
      atomicWrite(statsPath, {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        campaigns: urls.map((url) => cached.get(url)).filter(Boolean),
      });
    }
    source.updatedAt = new Date().toISOString();
    atomicWrite(projectsPath, source);
    log(`Refreshed ${refreshed} campaign(s), moved ${activeProjects.filter((project) => project.section === 'ended').length} ended campaign(s) out of Live, ${failures.length} fetch error(s).`);
    failures.forEach(log);
  } finally {
    if (lock !== undefined) fs.closeSync(lock);
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

main().catch((error) => {
  log(`Refresh failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
