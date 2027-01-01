"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

type Recognition = {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
};

function recognitionClass(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

const noSubscribe = () => () => {};

/** One spoken sentence turned into text by the browser (Chrome, Edge and Safari). */
export function useSpeechInput(onText: (text: string) => void, onError: (message: string) => void) {
  const supported = useSyncExternalStore(noSubscribe, () => recognitionClass() !== null, () => false);
  const [listening, setListening] = useState(false);
  const active = useRef<Recognition | null>(null);
  const latest = useRef({ onText, onError });
  useEffect(() => { latest.current = { onText, onError }; });

  const stop = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setListening(false);
  }, []);
  useEffect(() => () => { active.current?.abort(); }, []);

  const start = useCallback(() => {
    const Speech = recognitionClass();
    if (!Speech || active.current) return;
    const recognition = new Speech();
    recognition.lang = "en-AU";
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript.trim();
      if (text) latest.current.onText(text);
    };
    recognition.onerror = (event) => {
      if (event.error === "not-allowed") latest.current.onError("Allow microphone access in your browser to speak.");
      else if (event.error !== "aborted") latest.current.onError("Didn’t catch that. Try again.");
    };
    recognition.onend = () => {
      if (active.current === recognition) active.current = null;
      setListening(false);
    };
    active.current = recognition;
    setListening(true);
    recognition.start();
  }, []);

  return { supported, listening, start, stop };
}
