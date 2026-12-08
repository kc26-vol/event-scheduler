"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

declare global {
  interface Window {
    dataLayer?: IArguments[];
    gtag?: (...args: unknown[]) => void;
  }
}

export default function GoogleAnalytics({
  measurementId,
  origin,
}: {
  measurementId: string;
  origin: string;
}) {
  const pathname = usePathname();
  const previousLocation = useRef<string | null>(null);

  useEffect(() => {
    if (window.location.origin !== origin || !pathname) return;
    const pageLocation = origin + pathname;
    if (previousLocation.current === pageLocation) return;

    if (!window.gtag) {
      window.dataLayer ??= [];
      window.gtag = function () {
        window.dataLayer!.push(arguments);
      };
      window.gtag("js", new Date());
      const script = document.createElement("script");
      script.async = true;
      script.src =
        "https://www.googletagmanager.com/gtag/js?id=" + measurementId;
      document.head.appendChild(script);
    }

    // Registration and sign-in links can carry credentials in their query string.
    window.gtag("set", {
      page_location: pageLocation,
      page_referrer:
        previousLocation.current ||
        (document.referrer ? new URL(document.referrer).origin : ""),
    });
    if (!previousLocation.current)
      window.gtag("config", measurementId, {
        send_page_view: false,
        cookie_domain: window.location.hostname,
      });
    window.gtag("event", "page_view", { send_to: measurementId });
    previousLocation.current = pageLocation;
  }, [measurementId, origin, pathname]);

  return null;
}
