"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { EnglishAnswer } from "@/lib/types";
import { isEnglishLevel } from "@/lib/english-level";
import { englishLabel } from "@/lib/english-label";
import styles from "./EnglishSupportFields.module.css";

type Props = {
  saved: EnglishAnswer;
  value: EnglishAnswer;
  onChange: (answer: EnglishAnswer) => void;
  disabled?: boolean;
  compact?: boolean;
  readOnly?: boolean;
};

export function EnglishSupportFields({
  saved,
  value,
  onChange,
  disabled,
  compact,
  readOnly,
}: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const changeButton = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLFieldSetElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (open)
      options.current
        ?.querySelector<HTMLInputElement>("input:checked")
        ?.focus();
    else changeButton.current?.focus();
  }, [open]);
  if (readOnly || (compact && isEnglishLevel(saved) && !open)) {
    return (
      <div className={styles.summary} role="group" aria-label="英語対応">
        <strong>英語対応</strong>
        <span>
          {saved === "conversational" || saved === "business" ? "対応可・" : ""}
          {englishLabel(saved)}
        </span>
        {!readOnly && (
          <button
            type="button"
            className="light"
            aria-label="英語対応を変更"
            disabled={disabled}
            ref={changeButton}
            aria-expanded={false}
            onClick={() => {
              moveFocus.current = true;
              setOpen(true);
            }}
          >
            変更
          </button>
        )}
      </div>
    );
  }
  const yes = value !== null && value !== "none";
  return (
    <div className={styles.editor}>
      <fieldset disabled={disabled} ref={options}>
        <legend>英語での対応は可能ですか？</legend>
        <div className={styles.options}>
          <label>
            <input
              type="radio"
              name={id + "-support"}
              checked={yes}
              onChange={() => onChange("ungraded")}
            />
            対応可
          </label>
          <label>
            <input
              type="radio"
              name={id + "-support"}
              checked={value === "none"}
              onChange={() => onChange("none")}
            />
            対応不可
          </label>
        </div>
      </fieldset>
      {yes && (
        <fieldset disabled={disabled}>
          <legend>英語のレベル</legend>
          <div className={styles.options}>
            {(["conversational", "business"] as const).map((level) => (
              <label key={level}>
                <input
                  type="radio"
                  name={id + "-level"}
                  checked={value === level}
                  onChange={() => onChange(level)}
                />
                {englishLabel(level)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {(value !== saved || open) && (
        <button
          type="button"
          className="light"
          disabled={disabled}
          onClick={() => {
            onChange(saved);
            moveFocus.current = open;
            setOpen(false);
          }}
        >
          英語対応の変更を取り消す
        </button>
      )}
    </div>
  );
}
