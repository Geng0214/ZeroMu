import { loadSkills, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { readdirSync, readFile } from "@toonflow/file";
import { join } from "node:path";

export function loadSkillDirectories(directories: string[], cwd = directories[0]!) {
  // SDK 识别 SKILL.md；显式传入小驼峰主文件，让两种布局共用同名优先级和解析规则。
  const skillPaths = directories.flatMap(directory => {
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === "ENOENT") return []; throw cause; }
    return [directory, ...entries.filter(entry => entry.isDirectory()).flatMap(entry => {
      const root = join(directory, entry.name);
      return readdirSync(root, { withFileTypes: true }).some(file => file.isFile() && file.name === "skill.md")
        ? [join(root, "skill.md")] : [];
    })];
  });
  return loadSkills({ cwd, agentDir: join(cwd, ".agent"), includeDefaults: false, skillPaths });
}

export async function readSkillMetadata({ name, filePath }: { name: string; filePath: string }) {
  const { frontmatter } = parseFrontmatter(await readFile(filePath, "utf8"));
  const metadata = frontmatter.metadata && typeof frontmatter.metadata === "object" && !Array.isArray(frontmatter.metadata)
    ? frontmatter.metadata as Record<string, unknown> : {};
  const author = typeof metadata.author === "string" ? metadata.author : "";
  let github = "";
  if (typeof metadata.github === "string" && URL.canParse(metadata.github)) {
    const url = new URL(metadata.github);
    if (url.origin === "https://github.com" && !url.username && !url.password) github = url.href;
  }
  return {
    displayName: typeof metadata.displayName === "string" ? metadata.displayName.trim() || name : name,
    version: typeof metadata.version === "string" ? metadata.version.trim() : "",
    author,
    github,
    builtIn: author === "Toonflow" || author === "ZEROMU",
    userSelectable: metadata.userSelectable === true,
  };
}
