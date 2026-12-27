import type { SVGProps } from "react";

// Plain text mark. The upstream wordmark shapes are not part of Orbit.
export function OrbitWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 66 30" xmlns="http://www.w3.org/2000/svg">
      <text
        x="33"
        y="24"
        textAnchor="middle"
        fontFamily="Helvetica, Arial, sans-serif"
        fontSize="28"
        fontWeight="700"
        letterSpacing="2"
        fill="currentColor"
      >
        Orbit
      </text>
    </svg>
  );
}
