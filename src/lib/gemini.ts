import { GoogleGenAI } from "@google/genai";

export async function generateHeadlines(predictions: { id: string, text: string }[], apiKey: string) {
  if (!apiKey) return null;

  try {
    const ai = new GoogleGenAI({ apiKey });
    
    const prompt = `
      You are a creative futurist headline writer. 
      I will give you a list of predictions about the future of education.
      For each one, provide a snappy, punchy future-news headline (max 8 words).
      
      Input Format:
      ID: [id] | Prediction: [text]
      
      Output Format (JSON):
      [
        { "id": "[id]", "headline": "[headline]" }
      ]

      Predictions:
      ${predictions.map(p => `ID: ${p.id} | Prediction: ${p.text}`).join('\n')}
    `;

    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
      }
    });
    
    const text = response.text || "";
    
    // Extract JSON
    try {
      return JSON.parse(text);
    } catch (e) {
      // Fallback extraction if model includes markdown
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
    }
    return null;
  } catch (error) {
    console.error("Gemini API Error:", error);
    return null;
  }
}

export function getFallbackHeadline(prediction: string) {
  const templates = [
    "Future Vision: ${txt}",
    "2050 Education: ${txt} Becomes Reality",
    "Beyond the Classroom: ${txt} Shift",
    "Digital Paradigm: ${txt} Leading the Way",
    "The New Era of Learning: ${txt}"
  ];
  const template = templates[Math.floor(Math.random() * templates.length)];
  return template.replace("${txt}", prediction);
}
