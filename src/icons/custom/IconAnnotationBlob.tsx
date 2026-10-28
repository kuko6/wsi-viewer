import { forwardRef, SVGProps } from "react";

interface IconAnnotationBlobProps
  extends Omit<SVGProps<SVGSVGElement>, "stroke"> {
  size?: number | string;
  color?: string;
  stroke?: number | string;
}

export const IconAnnotationBlob = forwardRef<
  SVGSVGElement,
  IconAnnotationBlobProps
>(
  ({ size = 24, color = "currentColor", stroke = 2, ...rest }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...rest}
    >
      <path d="M21 11C21 14 19 17 15 18C11 19 7 17 6 13C5.5 10 6 6 9 4.5C12 3 15 4 17 6.5C19 8 21 9 21 11Z" />
    </svg>
  ),
);
IconAnnotationBlob.displayName = "IconAnnotationBlob";
