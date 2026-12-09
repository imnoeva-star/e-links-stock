import type React from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "e-links-intro": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

declare global {
  interface ELinksIntroElement extends HTMLElement {
    playWelcome(name?: string): Promise<void>;
    dismiss(): Promise<void>;
  }
}
