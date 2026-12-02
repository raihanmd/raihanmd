#!/usr/bin/env node
// Regenerates assets/dashboard-{light,dark}.svg for the profile README.
//
// Public contributions only: the numbers come from GitHub's own contribution
// graph plus public PR/issue searches, so a plain GITHUB_TOKEN is enough and
// nothing from private repositories can leak into the card. Set
// DASHBOARD_TOKEN to use a different token, and DASHBOARD_USER to render
// another account.

import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LOGIN = process.env.DASHBOARD_USER || "raihanmd";
const TOKEN =
  process.env.DASHBOARD_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!TOKEN) {
  console.error("dashboard: set GITHUB_TOKEN or DASHBOARD_TOKEN to run");
  process.exit(1);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

async function gql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": `${LOGIN}-profile-dashboard`,
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors?.length) {
    const detail = body.errors?.map((e) => e.message).join("; ") || res.statusText;
    throw new Error(`GraphQL: ${detail}`);
  }
  return body.data;
}

const monthWindows = (fromYear, until) => {
  const out = [];
  const cursor = new Date(Date.UTC(fromYear, 0, 1));
  const end = new Date(Date.UTC(until.getUTCFullYear(), until.getUTCMonth(), 1));
  while (cursor <= end) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth();
    const start = new Date(Date.UTC(y, m, 1));
    const last = new Date(Date.UTC(y, m + 1, 0));
    out.push({
      key: `${y}-${String(m + 1).padStart(2, "0")}`,
      year: y,
      from: start.toISOString().replace(".000Z", "Z"),
      to: `${last.toISOString().slice(0, 10)}T23:59:59Z`,
    });
    cursor.setUTCMonth(m + 1);
  }
  return out;
};

const chunks = (items, size) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

async function fetchMonths(months) {
  const series = [];
  for (const group of chunks(months, 20)) {
    const fields = group
      .map(
        (m, i) =>
          `m${i}: contributionsCollection(from: "${m.from}", to: "${m.to}") {` +
          ` totalCommitContributions totalPullRequestContributions` +
          ` totalIssueContributions totalPullRequestReviewContributions }`
      )
      .join("\n");
    const data = await gql(`query ($login: String!) { user(login: $login) { ${fields} } }`, { login: LOGIN });
    group.forEach((m, i) => {
      const c = data.user[`m${i}`];
      series.push({
        key: m.key,
        year: m.year,
        commits: c.totalCommitContributions,
        prs: c.totalPullRequestContributions,
        issues: c.totalIssueContributions,
        reviews: c.totalPullRequestReviewContributions,
      });
    });
  }
  return series;
}

async function fetchAccount() {
  const repos = [];
  let cursor = null;
  let starred = 0;
  do {
    const data = await gql(`query ($login: String!, $cursor: String) {
      user(login: $login) {
        starredRepositories { totalCount }
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name color } }
            }
          }
        }
      }
    }`, { login: LOGIN, cursor });
    starred = data.user.starredRepositories.totalCount;
    repos.push(...data.user.repositories.nodes);
    cursor = data.user.repositories.pageInfo.hasNextPage
      ? data.user.repositories.pageInfo.endCursor
      : null;
  } while (cursor);

  const bytes = new Map();
  let starsEarned = 0;
  for (const repo of repos) {
    starsEarned += repo.stargazerCount;
    for (const edge of repo.languages?.edges ?? []) {
      const prev = bytes.get(edge.node.name) ?? { name: edge.node.name, color: edge.node.color, size: 0 };
      prev.size += edge.size;
      bytes.set(edge.node.name, prev);
    }
  }
  return { starred, starsEarned, repos: repos.length, languages: [...bytes.values()] };
}

// Search caps at 1000 results per query, so walk one calendar year at a time.
async function fetchPublicSearch(kind, years) {
  const nodes = [];
  for (const year of years) {
    let cursor = null;
    do {
      const data = await gql(`query ($q: String!, $cursor: String) {
        search(query: $q, type: ISSUE, first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes { ... on PullRequest { additions deletions repository { nameWithOwner } } }
        }
      }`, {
        q: `${kind} created:${year}-01-01..${year}-12-31 is:public`,
        cursor,
      });
      for (const node of data.search.nodes) {
        if (node) nodes.push({ ...node, year });
      }
      cursor = data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null;
    } while (cursor);
  }
  return nodes;
}

const sum = (list, pick) => list.reduce((acc, item) => acc + (pick(item) ?? 0), 0);

function summarize(series, account, prs, issues, reviews) {
  const collected = [...prs, ...issues, ...reviews];
  const contributedTo = new Set(
    collected.map((item) => item.repository?.nameWithOwner).filter(Boolean)
  );
  const byYear = new Map();
  for (const pr of prs) {
    const row = byYear.get(pr.year) ?? { year: pr.year, additions: 0, deletions: 0 };
    row.additions += pr.additions;
    row.deletions += pr.deletions;
    byYear.set(pr.year, row);
  }
  return {
    login: LOGIN,
    metrics: {
      starredRepos: account.starred,
      starsEarned: account.starsEarned,
      contributedTo: contributedTo.size,
      pullRequests: sum(series, (m) => m.prs),
      additions: sum(prs, (p) => p.additions),
      deletions: sum(prs, (p) => p.deletions),
      issues: sum(series, (m) => m.issues),
      reviews: sum(series, (m) => m.reviews),
    },
    prCodeChangesByYear: [...byYear.values()].sort((a, b) => a.year - b.year),
    languages: account.languages,
    series,
  };
}

const ICONS = {
  star: { color: "#FF9B5D", path: "M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z", fill: "none" },
  starSolid: { color: "#FF9B5D", path: "M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z", fill: "#FF9B5D" },
  book: { color: "#8B7BEE", path: "M5.2 4.6h11.1a2.4 2.4 0 0 1 2.4 2.4v12.4H7.6a2.4 2.4 0 0 1-2.4-2.4zM5.2 16.4a2.4 2.4 0 0 1 2.4-2.4h11.1", fill: "none" },
  pullRequest: { color: "#CC4D4D", path: "M6 7.5a2 2 0 1 0 0-.1zM6 16.5a2 2 0 1 0 0-.1zM18 16.5a2 2 0 1 0 0-.1zM6 9.7v4.6M18 14.3V9.6a3.2 3.2 0 0 0-3.2-3.2h-2.2M10.4 4.2L8 6.4l2.4 2.2", fill: "none" },
  issue: { color: "#E7C766", path: "M12 3.8a8.2 8.2 0 1 0 0 16.4 8.2 8.2 0 0 0 0-16.4zM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z", fill: "none" },
  review: { color: "#6DA4F6", path: "M4.6 5.4h14.8a1.4 1.4 0 0 1 1.4 1.4v8.4a1.4 1.4 0 0 1-1.4 1.4h-6.6L8 20v-3.4H4.6A1.4 1.4 0 0 1 3.2 15.2V6.8a1.4 1.4 0 0 1 1.4-1.4zM9.2 9.4l-1.8 2 1.8 2M14.8 9.4l1.8 2-1.8 2M12.8 8.8l-1.6 5.2", fill: "none" },
};

const THEMES = {
  light: {
    background: "#FFFFFF",
    border: "#E0E0E0",
    title: "#3E3E3F",
    text: "#000000",
    muted: "#777777",
    grid: "#EDEDED",
  },
  dark: {
    background: "#242331",
    border: "#2F2E35",
    title: "#C1C1C1",
    text: "#FFFFFF",
    muted: "#777777",
    grid: "#2C2B36",
  },
};

// OSSInsight drew these four with their own palette; keep it so the card keeps
// its familiar look, and fall back to GitHub's language colour for the rest.
const LANGUAGE_COLORS = {
  TypeScript: "#F1E05A",
  Solidity: "#2B7489",
  JavaScript: "#3572A5",
  PHP: "#E34C26",
};

const SERIES = [
  { key: "commits", label: "commits", color: "#F1E05A", area: true },
  { key: "issues", label: "issues", color: "#34A352", area: true },
  { key: "prs", label: "pull_requests", color: "#D34764", area: true },
  { key: "reviews", label: "reviews", color: "#FF9D36", area: false },
];

const escapeXml = (value) =>
  String(value).replace(/[<>&"']/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[ch]);

const compact = (n) =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}k` : String(n);

function icon(name, cx, cy, scale = 1.35) {
  const shape = ICONS[name];
  return `<g transform="translate(${cx - 12 * scale}, ${cy - 12 * scale}) scale(${scale})"><path d="${shape.path}" fill="${shape.fill}" stroke="${shape.color}" stroke-width="${shape.fill === "none" ? 1.7 : 0.8}" stroke-linecap="round" stroke-linejoin="round"/></g>`;
}

function languageBands(languages) {
  const sorted = [...languages].sort((a, b) => b.size - a.size);
  const top = sorted.slice(0, 4);
  const rest = sorted.slice(4).reduce((acc, l) => acc + l.size, 0);
  const bands = top.map((l) => ({
    name: l.name,
    size: l.size,
    color: LANGUAGE_COLORS[l.name] || l.color || "#8B949E",
  }));
  if (rest > 0 && rest / (rest + top.reduce((a, l) => a + l.size, 0)) > 0.01) {
    bands.push({ name: "Other", size: rest, color: "#8B949E" });
  }
  return bands;
}

function renderSvg(data, theme) {
  const t = THEMES[theme];
  const W = 1542;
  const H = 830;
  const left = 56;
  const valueX = 415;
  const rows = [
    { icon: "star", label: "Starred Repos", value: compact(data.metrics.starredRepos) },
    { icon: "starSolid", label: "Stars Earned", value: compact(data.metrics.starsEarned) },
    { icon: "book", label: "Contributed to", value: compact(data.metrics.contributedTo) },
    { icon: "pullRequest", label: "Pull Requests", value: compact(data.metrics.pullRequests) },
    { icon: "pullRequest", label: "PR Code Changes", value: null },
    { icon: "issue", label: "Issues", value: compact(data.metrics.issues) },
    { icon: "review", label: "Code Reviews", value: compact(data.metrics.reviews) },
  ];

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Dashboard stats of @${escapeXml(data.login)}">`);
  parts.push(`<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="24" fill="${t.background}" stroke="${t.border}"/>`);
  parts.push(`<g font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif">`);

  parts.push(`<text x="${left}" y="78" font-size="34" font-weight="700" fill="${t.title}">${escapeXml(data.login)}&apos;s GitHub Dashboard</text>`);

  rows.forEach((row, i) => {
    const base = 130 + i * 62;
    parts.push(icon(row.icon, 78, base - 9));
    parts.push(`<text x="112" y="${base}" font-size="26" fill="${t.text}">${escapeXml(row.label)}</text>`);
    if (row.value !== null) {
      parts.push(`<text x="${valueX}" y="${base}" font-size="26" fill="${t.text}">${escapeXml(row.value)}</text>`);
      return;
    }
    const adds = data.metrics.additions.toLocaleString("en-US");
    const dels = data.metrics.deletions.toLocaleString("en-US");
    parts.push(`<text x="${valueX - 22}" y="${base}" font-size="26" fill="#6CA963">+${escapeXml(adds)}</text>`);
    parts.push(`<text x="${valueX + 130}" y="${base}" font-size="26" fill="${t.muted}">/</text>`);
    parts.push(`<text x="${valueX + 160}" y="${base}" font-size="26" fill="#D45D52">-${escapeXml(dels)}</text>`);
  });

  const bands = languageBands(data.languages);
  const total = bands.reduce((acc, b) => acc + b.size, 0) || 1;
  let x = left - 7;
  const barWidth = 718;
  parts.push(`<g>`);
  bands.forEach((band, i) => {
    const w = (band.size / total) * barWidth;
    const isFirst = i === 0;
    const isLast = i === bands.length - 1;
    const r = 6;
    parts.push(
      `<path d="${roundedSegment(x, 568, w, 12, r, isFirst, isLast)}" fill="${band.color}"/>`
    );
    x += w;
  });
  parts.push(`</g>`);

  const slot = barWidth / bands.length;
  bands.forEach((band, i) => {
    const cx = left - 7 + 20 + i * slot;
    parts.push(`<circle cx="${cx}" cy="646" r="10" fill="${band.color}"/>`);
    parts.push(`<text x="${cx + 20}" y="653" font-size="21" fill="${t.text}">${escapeXml(band.name)}</text>`);
  });

  parts.push(renderChart(data.series, t, theme));
  parts.push(`</g>`);
  parts.push(`</svg>`);
  return parts.join("\n");
}

function roundedSegment(x, y, w, h, r, isFirst, isLast) {
  const rx = Math.min(r, w / 2);
  if (w <= 0.5) return "";
  if (isFirst && isLast) return `M${x + rx} ${y}h${w - rx * 2}a${rx} ${rx} 0 0 1 0 ${h}h-${w - rx * 2}a${rx} ${rx} 0 0 1 0 -${h}z`;
  if (isFirst) return `M${x + rx} ${y}h${w - rx}a${rx} ${rx} 0 0 1 ${rx} ${rx}v${h - rx * 2}a${rx} ${rx} 0 0 1 -${rx} ${rx}h-${w - rx}z`;
  if (isLast) return `M${x} ${y}h${w - rx}a${rx} ${rx} 0 0 1 ${rx} ${rx}v${h - rx * 2}a${rx} ${rx} 0 0 1 -${rx} ${rx}h-${w - rx}z`;
  return `M${x} ${y}h${w}v${h}h-${w}z`;
}

function renderChart(series, t, theme) {
  const plot = { x0: 855, x1: 1466, top: 193, base: 673 };
  const months = series.length || 1;
  const stepX = (plot.x1 - plot.x0) / months;
  const xAt = (i) => plot.x0 + stepX * (i + 0.5);

  const rawMax = Math.max(
    1,
    ...SERIES.flatMap((s) => series.map((m) => m[s.key] ?? 0))
  );
  const maxTick = rawMax > 100 ? rawMax : rawMax > 50 ? 100 : 50;
  const yAt = (v) => plot.base - (v / maxTick) * (plot.base - plot.top);

  const ticks = rawMax > 100
    ? [0, 50, 100, rawMax]
    : [0, Math.round((maxTick / 2) / 5) * 5, maxTick];
  const out = [];
  out.push(`<g>`);
  for (const tick of ticks) {
    const y = yAt(tick);
    out.push(`<line x1="${plot.x0}" y1="${y}" x2="${plot.x1}" y2="${y}" stroke="${t.grid}" stroke-width="1" stroke-dasharray="6 6"/>`);
    out.push(`<text x="${plot.x0 - 18}" y="${y + 7}" font-size="22" fill="${t.muted}" text-anchor="end">${tick}</text>`);
  }

  const years = [...new Set(series.map((m) => m.year))];
  for (const year of years) {
    if (year === series[0].year) continue;
    const idx = series.findIndex((m) => m.year === year);
    if (idx < 0) continue;
    out.push(`<text x="${xAt(idx)}" y="694" font-size="22" fill="${t.muted}" text-anchor="middle">${year}</text>`);
  }

  for (const s of SERIES) {
    const points = series.map((m, i) => [xAt(i), yAt(m[s.key] ?? 0)]);
    if (points.length === 0) continue;
    const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
    if (s.area) {
      const area = `${line} L${points[points.length - 1][0].toFixed(1)} ${plot.base} L${points[0][0].toFixed(1)} ${plot.base} Z`;
      out.push(`<path d="${area}" fill="${s.color}" fill-opacity="${theme === "dark" ? 0.16 : 0.2}"/>`);
    }
    out.push(`<path d="${line}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`);
  }

  let lx = 809;
  const ly = 121;
  SERIES.forEach((s) => {
    out.push(`<circle cx="${lx}" cy="${ly}" r="9" fill="${s.color}"/>`);
    const label = s.label;
    out.push(`<text x="${lx + 22}" y="${ly + 9}" font-size="24" fill="${t.text}">${escapeXml(label)}</text>`);
    lx += 22 + label.length * 11.6 + 34;
  });
  out.push(`</g>`);
  return out.join("\n");
}

async function main() {
  const now = new Date();
  const years = [];
  const firstYear = (await gql(
    `query ($login: String!) { user(login: $login) { contributionsCollection { contributionYears } } }`,
    { login: LOGIN }
  )).user.contributionsCollection.contributionYears;
  const startYear = Math.min(...firstYear);
  for (let y = startYear; y <= now.getUTCFullYear(); y += 1) years.push(y);

  const [account, series, prs, issues, reviews] = await Promise.all([
    fetchAccount(),
    fetchMonths(monthWindows(startYear, now)),
    fetchPublicSearch(`author:${LOGIN} type:pr`, years),
    fetchPublicSearch(`author:${LOGIN} type:issue`, years),
    fetchPublicSearch(`reviewed-by:${LOGIN} type:pr`, years),
  ]);

  const data = summarize(series, account, prs, issues, reviews);
  await mkdir(join(ROOT, "assets"), { recursive: true });
  await Promise.all([
    writeFile(join(ROOT, "assets", "dashboard-light.svg"), renderSvg(data, "light") + "\n"),
    writeFile(join(ROOT, "assets", "dashboard-dark.svg"), renderSvg(data, "dark") + "\n"),
    writeFile(join(ROOT, "assets", "dashboard.json"), JSON.stringify(data, null, 2) + "\n"),
  ]);
  console.log(
    `dashboard: ${data.metrics.pullRequests} PRs, ${data.metrics.issues} issues, ` +
      `${data.metrics.reviews} reviews, ${data.series.length} months rendered`
  );
}

main().catch((error) => {
  console.error(`dashboard: ${error.message}`);
  process.exit(1);
});