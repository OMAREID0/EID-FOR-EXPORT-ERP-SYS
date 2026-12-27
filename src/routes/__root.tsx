import { FormWords } from "@/components/form-words";
import { NightKilnAtmosphere } from "@/components/night-kiln";
import { PreviewHostBridge } from "@/components/preview-host-bridge";
import { AuthProvider } from "@/lib/auth/provider";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { Toaster } from "sonner";
import appCss from "../styles.css?url";

const APP_NAME = "eid erp";
/** Runs before the page is drawn, so a PC set to English does not show Arabic first. */
const SET_LANGUAGE = `try{if(localStorage.getItem("plant-lang")==="en"){document.documentElement.lang="en";document.documentElement.dir="ltr"}}catch(e){}`;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: APP_NAME },
      { name: "theme-color", content: "#0C0A09" },
      {
        name: "description",
        content: "Single-site charcoal plant ledger — wood FIFO, kilns, bags, cash.",
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/__grok/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/__grok/icon-180.png" },
    ],
  }),
  component: () => (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SET_LANGUAGE }} />
        <HeadContent />
      </head>
      <body className="nk">
        <NightKilnAtmosphere />
        <PreviewHostBridge />
        <FormWords />
        <AuthProvider>
          <Outlet />
        </AuthProvider>
        <Toaster
          position="top-center"
          theme="dark"
          toastOptions={{
            style: {
              background: "#1C1815",
              color: "#E8DFD2",
              border: "1px solid rgba(232, 223, 210, 0.08)",
            },
          }}
        />
        <Scripts />
      </body>
    </html>
  ),
});
