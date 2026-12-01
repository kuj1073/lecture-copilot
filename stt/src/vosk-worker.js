const { createModel } = window.Vosk; // vosk-browser는 UMD 빌드만 제공해 번들러 없이는 <script> 전역으로 불러와야 함

const SAMPLE_RATE = 16000;

let modelPromise = null;

export function loadVoskModel(modelUrl) {
  if (!modelPromise) {
    modelPromise = createModel(modelUrl).catch((error) => {
      modelPromise = null;
      throw error;
    });
  }
  return modelPromise;
}

export function createRecognizer(model, sampleRate = SAMPLE_RATE) {
  const recognizer = new model.KaldiRecognizer(sampleRate);
  recognizer.setWords(true);
  return recognizer;
}
