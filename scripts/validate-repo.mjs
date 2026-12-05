import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SKILLS_DIR = path.join(ROOT, 'plugins', 'everything-evenhub', 'skills')
const JSON_MANIFESTS = [
  'package.json',
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
  'plugins/everything-evenhub/.claude-plugin/plugin.json',
]

const errors = []

// 1. Validate JSON manifests
for (const relPath of JSON_MANIFESTS) {
  const fullPath = path.join(ROOT, relPath)
  if (!fs.existsSync(fullPath)) {
    errors.push(`Missing JSON manifest: ${relPath}`)
    continue
  }
  try {
    JSON.parse(fs.readFileSync(fullPath, 'utf8'))
  } catch (err) {
    errors.push(`Invalid JSON in ${relPath}: ${err.message}`)
  }
}

// 2. Validate every skill directory has SKILL.md with valid frontmatter
const skillDirs = fs
  .readdirSync(SKILLS_DIR)
  .filter((entry) => fs.statSync(path.join(SKILLS_DIR, entry)).isDirectory())
  .sort()

if (skillDirs.length === 0) {
  errors.push('No skill directories found under plugins/everything-evenhub/skills')
}

const markdownFiles = [path.join(ROOT, 'README.md')]
const readmeText = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')

for (const dirName of skillDirs) {
  const skillPath = path.join(SKILLS_DIR, dirName, 'SKILL.md')
  if (!fs.existsSync(skillPath)) {
    errors.push(`Missing SKILL.md for skill '${dirName}'`)
    continue
  }

  markdownFiles.push(skillPath)
  const content = fs.readFileSync(skillPath, 'utf8')
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!fmMatch) {
    errors.push(`Missing YAML frontmatter in ${path.relative(ROOT, skillPath)}`)
    continue
  }

  const fm = fmMatch[1]
  const nameMatch = fm.match(/^name:\s*(.+)$/m)
  const descMatch = fm.match(/^description:\s*(.+)$/m)

  if (!nameMatch) {
    errors.push(`Missing 'name' in frontmatter of ${path.relative(ROOT, skillPath)}`)
  } else {
    const declaredName = nameMatch[1].trim().replace(/^['"]|['"]$/g, '')
    if (declaredName !== dirName) {
      errors.push(
        `Frontmatter name '${declaredName}' does not match directory '${dirName}' in ${path.relative(ROOT, skillPath)}`,
      )
    }
  }

  if (!descMatch) {
    errors.push(`Missing 'description' in frontmatter of ${path.relative(ROOT, skillPath)}`)
  }

  if (!readmeText.includes(`\`${dirName}\``)) {
    errors.push(`Skill '${dirName}' is not documented in README.md`)
  }
}

// 3. Validate relative Markdown links in README.md and all SKILL.md files
const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g
for (const mdFile of markdownFiles) {
  const content = fs.readFileSync(mdFile, 'utf8')
  // Strip fenced code blocks so example snippets are not treated as links.
  const withoutCode = content.replace(/```[\s\S]*?```/g, '')
  for (const match of withoutCode.matchAll(linkPattern)) {
    const rawTarget = match[1].trim()
    if (
      rawTarget.startsWith('http://') ||
      rawTarget.startsWith('https://') ||
      rawTarget.startsWith('#') ||
      rawTarget.startsWith('mailto:')
    ) {
      continue
    }
    const cleanTarget = rawTarget.split('#')[0].split('?')[0]
    if (!cleanTarget) continue

    const resolved = path.resolve(path.dirname(mdFile), cleanTarget)
    if (!fs.existsSync(resolved)) {
      errors.push(
        `Broken relative link in ${path.relative(ROOT, mdFile)}: '${rawTarget}'`,
      )
    }
  }
}

if (errors.length > 0) {
  console.error('Repository validation failed:')
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

console.log(
  `Validation passed: ${JSON_MANIFESTS.length} manifests, ${skillDirs.length} skills, ${markdownFiles.length} markdown files checked.`,
)
