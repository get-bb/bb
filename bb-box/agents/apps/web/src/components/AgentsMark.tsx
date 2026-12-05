import type { SVGProps } from "react";

// Agents' mark: "AG" in a rounded square, in the colour of the text around it. `public/`
// holds the same mark (mark.svg).
export function AgentsMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="2" y="2" width="20" height="20" rx="5" />
      <path d="m5.5 15.75 2.75-7.5L11 15.75M6.5 13h3.5" />
      <path d="M18.5 9.5a3 3.75 0 1 0 0 5v-2H16" />
    </svg>
  );
}
