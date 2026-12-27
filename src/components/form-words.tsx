/** The browser says what is wrong with a box, in the language of the PC. This puts our words in its place. */
import { currentLang } from "@/components/language";
import { t } from "@/lib/plant/i18n";
import { useEffect } from "react";

type Box = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function say(e: Event) {
  const box = e.target as Box;
  box.setCustomValidity("");
  const { valueMissing, tooShort } = box.validity;
  // Only a new password can be too short.
  box.setCustomValidity(t(currentLang(), valueMissing ? "boxIsNeeded" : tooShort ? "passwordRule" : "boxIsWrong"));
}

/** Our words of the last try would stop the next one, so they go before the browser looks again. */
function lookAgain(e: Event) {
  if (e instanceof KeyboardEvent && e.key !== "Enter") return;
  for (const box of document.querySelectorAll<Box>("input:invalid, select:invalid, textarea:invalid")) box.setCustomValidity("");
}

export function FormWords() {
  useEffect(() => {
    document.addEventListener("invalid", say, true);
    document.addEventListener("click", lookAgain, true);
    document.addEventListener("keydown", lookAgain, true);
    return () => {
      document.removeEventListener("invalid", say, true);
      document.removeEventListener("click", lookAgain, true);
      document.removeEventListener("keydown", lookAgain, true);
    };
  }, []);
  return null;
}
