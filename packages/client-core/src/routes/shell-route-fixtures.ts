import type { ShellDocumentClass } from "./shell-routes.js";

export interface ShellDocumentFixture {
  href: string;
  serverUrl: string;
  canonical: string | null;
  route: "api" | "root" | "app" | null;
  expected: ShellDocumentClass;
}

const ROOT = "https://bee.getbb.app";
const PREFIXED = "https://box.example.ts.net/bb";
const BOX = "https://box.example.ts.net";

export const SHELL_DOCUMENT_FIXTURES: readonly ShellDocumentFixture[] = [
  {
    href: `${ROOT}/projects/proj_1/threads/thr_1`,
    serverUrl: ROOT,
    canonical: "/projects/proj_1/threads/thr_1",
    route: "app",
    expected: "thread",
  },
  {
    href: `${ROOT}/threads/thr_1?panel=/api/v1/x#/api`,
    serverUrl: ROOT,
    canonical: "/threads/thr_1",
    route: "app",
    expected: "thread",
  },
  {
    href: `${ROOT}/`,
    serverUrl: ROOT,
    canonical: "/",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/tools/a%20b`,
    serverUrl: ROOT,
    canonical: "/tools/a b",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/projects/proj_1/threads/%74hr_1`,
    serverUrl: ROOT,
    canonical: "/projects/proj_1/threads/thr_1",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/PROJECTS/proj_1/THREADS/thr_1`,
    serverUrl: ROOT,
    canonical: "/PROJECTS/proj_1/THREADS/thr_1",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/api/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/index.html",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}/%61pi/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/index.html",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}/api%2Fv1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/api%2Fv1/file-previews/prv_1/index.html",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/%2561pi/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/%2561pi/v1/file-previews/prv_1/index.html",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/api/v1/file-previews/prv_1/%A4.html`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/%A4.html",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}\\api\\v1\\file-previews\\prv_1\\index.html`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/index.html",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}/projects/../api/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/index.html",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}/projects/%2E%2E/api/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/index.html",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}//api/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "//api/v1/file-previews/prv_1/index.html",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/API/v1/file-previews/prv_1/index.html`,
    serverUrl: ROOT,
    canonical: "/API/v1/file-previews/prv_1/index.html",
    route: "app",
    expected: "app",
  },
  {
    href: `${ROOT}/api/v1/file-previews/prv_1/`,
    serverUrl: ROOT,
    canonical: "/api/v1/file-previews/prv_1/",
    route: "api",
    expected: "server",
  },
  {
    href: `${ROOT}/health`,
    serverUrl: ROOT,
    canonical: "/health",
    route: "root",
    expected: "server",
  },
  {
    href: `${PREFIXED}/projects/proj_1/threads/thr_1`,
    serverUrl: PREFIXED,
    canonical: "/bb/projects/proj_1/threads/thr_1",
    route: null,
    expected: "thread",
  },
  {
    href: `${PREFIXED}/%61pi/v1/file-previews/prv_1/index.html`,
    serverUrl: PREFIXED,
    canonical: "/bb/api/v1/file-previews/prv_1/index.html",
    route: null,
    expected: "server",
  },
  {
    href: "https://box.example.ts.net/api/v1/file-previews/prv_1/a.html",
    serverUrl: PREFIXED,
    canonical: "/api/v1/file-previews/prv_1/a.html",
    route: null,
    expected: "server",
  },
  {
    href: `${BOX}/Team%20BB/`,
    serverUrl: `${BOX}/Team%20BB`,
    canonical: "/Team BB/",
    route: null,
    expected: "app",
  },
  {
    href: `${BOX}/Team%20BB/projects/proj_1/threads/thr_1`,
    serverUrl: `${BOX}/Team%20BB/`,
    canonical: "/Team BB/projects/proj_1/threads/thr_1",
    route: null,
    expected: "thread",
  },
  {
    href: `${BOX}/Team%20BB/%61pi/v1/file-previews/prv_1/index.html`,
    serverUrl: `${BOX}/Team%20BB`,
    canonical: "/Team BB/api/v1/file-previews/prv_1/index.html",
    route: null,
    expected: "server",
  },
  {
    href: `${BOX}/Team BB/`,
    serverUrl: `${BOX}/Team%20BB`,
    canonical: "/Team BB/",
    route: null,
    expected: "app",
  },
  {
    href: `${BOX}/team/`,
    serverUrl: `${BOX}/team`,
    canonical: "/team/",
    route: null,
    expected: "app",
  },
  {
    href: `${BOX}/team/threads/thr_1`,
    serverUrl: `${BOX}/team/`,
    canonical: "/team/threads/thr_1",
    route: null,
    expected: "thread",
  },
  {
    href: `${BOX}/teams/`,
    serverUrl: `${BOX}/team`,
    canonical: "/teams/",
    route: null,
    expected: "outside",
  },
  {
    href: "https://box.example.ts.net/elsewhere",
    serverUrl: PREFIXED,
    canonical: "/elsewhere",
    route: null,
    expected: "outside",
  },
  {
    href: "https://evil.example/projects/proj_1/threads/thr_1",
    serverUrl: ROOT,
    canonical: null,
    route: null,
    expected: "external",
  },
  {
    href: "https://user:pw@bee.getbb.app/projects/proj_1/threads/thr_1",
    serverUrl: ROOT,
    canonical: null,
    route: null,
    expected: "refused",
  },
  {
    href: "about:blank",
    serverUrl: ROOT,
    canonical: null,
    route: null,
    expected: "refused",
  },
  {
    href: "data:text/html,<script></script>",
    serverUrl: ROOT,
    canonical: null,
    route: null,
    expected: "refused",
  },
];
