import type { SVGProps } from "react";

// Do Code's mark: "DC" in a rounded square, in the colour of the text around it. `public/`
// holds the same mark as the favicons.
export function DoCodeMark(props: SVGProps<SVGSVGElement>) {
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
      <path d="M5.5 8.25h1.75a3.75 3.75 0 0 1 0 7.5H5.5z" />
      <path d="M18.6 9.6a3.1 3.75 0 1 0 0 4.8" />
    </svg>
  );
}
