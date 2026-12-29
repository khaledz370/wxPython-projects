"""Offline JSON-lines worker. The Rust job owns this process and its lifetime."""
import json
import os
import re
import sys
from pathlib import Path

import ctranslate2
import sentencepiece

# Keep subtitle formatting, speaker boundaries and line breaks outside the model.
SEPARATOR = re.compile(r"(<[^>\n]+>|\{\\[^}]*\}|\n|\\[Nnh])")
folder = Path(sys.argv[1])
sp = sentencepiece.SentencePieceProcessor(model_proto=(folder / "sentencepiece.bpe.model").read_bytes())


def load_model():
    gpu = Path(sys.executable).parent / "nvidia/cublas/bin"
    if gpu.is_dir():
        os.environ["PATH"] = str(gpu) + os.pathsep + os.environ.get("PATH", "")
    try:
        if ctranslate2.get_cuda_device_count():
            engine = ctranslate2.Translator(str(folder), device="cuda", compute_type="int8_float16")
            # Some CUDA libraries are loaded only on the first translation.
            engine.translate_batch([["__ar__", "▁Hello", "</s>"]], beam_size=1)
            return engine
    except (RuntimeError, ValueError):
        pass
    return ctranslate2.Translator(str(folder), device="cpu", compute_type="int8",
                                 intra_threads=min(8, max(1, (os.cpu_count() or 2) // 2)))


def send(**message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def translate(engine, texts, target):
    parts = [SEPARATOR.split(text) for text in texts]
    unique = dict.fromkeys(s.strip() for line in parts for s in line[::2] if any(c.isalpha() for c in s))
    if not unique:
        return texts
    # SMaLL-100 takes the target language on the encoder side and infers the source.
    # Sort by token count to keep padding small. Decode repeated dialogue just once per file.
    entries = [(text, sp.encode(text, out_type=str)) for text in unique]
    entries.sort(key=lambda item: len(item[1]))
    if len(entries[-1][1]) > 1000:
        raise ValueError("A subtitle line exceeds the model limit. Split the long cue and retry.")
    batch_size = 64 if engine.device == "cuda" else 24
    for start in range(0, len(entries), batch_size):
        batch = entries[start:start + batch_size]
        tokens = [[f"__{target}__", *pieces, "</s>"] for _, pieces in batch]
        results = engine.translate_batch(
            tokens, beam_size=1,
            max_input_length=1024, max_decoding_length=min(1024, max(64, len(tokens[-1]) * 3)),
            no_repeat_ngram_size=4,
        )
        for (text, _), result in zip(batch, results, strict=True):
            decoded = sp.decode(result.hypotheses[0]).strip()
            if not decoded:
                raise ValueError("The model returned an empty translation. Check the source language.")
            unique[text] = decoded
        send(progress=(start + len(batch)) / len(entries))

    for line in parts:
        for i in range(0, len(line), 2):
            original = line[i].strip()
            if original in unique:
                line[i] = line[i].replace(original, unique[original])
    return ["".join(line) for line in parts]


if __name__ == "__main__":
    model = load_model()
    if "--check" in sys.argv:
        translate(model, ["Hello, how are you?"], "ar")
        print(model.device)
        sys.exit(0)
    send(device=model.device)
    for request in sys.stdin:
        try:
            send(texts=translate(model, **json.loads(request)))
        except Exception as error:
            send(error=str(error))
