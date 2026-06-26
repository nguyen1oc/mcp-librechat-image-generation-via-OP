import axios from 'axios';

async function downloadImage(url) {
  try {
    console.log(`Downloading remote image from: ${url}`);
    const downloadRes = await axios.get(url, { responseType: 'arraybuffer', timeout: 30000 });
    const contentType = downloadRes.headers['content-type'] || 'image/png';
    const base64 = Buffer.from(downloadRes.data).toString('base64');
    return { base64, contentType };
  } catch (err) {
    console.error("Failed to download image from URL:", url, err.message);
    throw new Error(`Failed to download image: ${err.message}`);
  }
}

export async function generateImageOnOpenRouter({ prompt, selectedModel, urlsToFetch, fetchImageById, extractFileId, apiKey }) {
  const useChatCompletions = selectedModel.includes("gemini");
  let base64Image = null;
  let mimeType = "image/png";

  if (useChatCompletions) {
    console.log(`Calling OpenRouter Chat Completions (Modalities) API: ${selectedModel}...`);
    let messages = [];
    if (urlsToFetch.length > 0) {
      const content = [{ type: "text", text: prompt }];
      for (const refUrl of urlsToFetch) {
        const fileId = extractFileId(refUrl);
        console.log(`Extracted file_id: "${fileId}" from: "${refUrl}"`);
        try {
          const { buffer, contentType } = await fetchImageById(fileId);
          const dataUrl = `data:${contentType};base64,${buffer.toString('base64')}`;
          content.push({ type: "image_url", image_url: { url: dataUrl } });
        } catch (fetchErr) {
          console.warn(`[Warning] Skipping reference image "${fileId}" due to fetch error: ${fetchErr.message}`);
        }
      }
      messages = [{ role: "user", content: content.length > 1 ? content : prompt }];
    } else {
      messages = [{ role: "user", content: prompt }];
    }

    const orResponse = await axios.post(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        model: selectedModel,
        messages,
        modalities: ["image", "text"]
      },
      {
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        timeout: 120000,
      }
    );

    const message = orResponse.data?.choices?.[0]?.message;
    if (!message) throw new Error("No choices returned from OpenRouter API.");

    if (message.images?.length > 0) {
      const raw = message.images[0];
      const imgUrl = typeof raw === 'string' ? raw : raw.url || raw.image_url?.url;
      if (imgUrl) {
        let decodedUrl = imgUrl;
        if (imgUrl.startsWith("data%3A") || imgUrl.includes("%3Bbase64%2C")) {
          decodedUrl = decodeURIComponent(imgUrl);
        }
        if (decodedUrl.startsWith("data:")) {
          const m = decodedUrl.match(/^data:([^;]+);base64,(.+)$/);
          if (m) { mimeType = m[1]; base64Image = m[2]; }
        } else if (decodedUrl.startsWith("http://") || decodedUrl.startsWith("https://")) {
          const download = await downloadImage(decodedUrl);
          base64Image = download.base64;
          mimeType = download.contentType;
        }
      }
    }

    if (!base64Image && message.content) {
      let contentToScan = message.content;
      if (message.content.includes("data%3A") || message.content.includes("%3Bbase64%2C")) {
        contentToScan = decodeURIComponent(message.content);
      }
      const m = contentToScan.match(/data:image\/([^;]+);base64,([A-Za-z0-9+/=]+)/);
      if (m) { mimeType = `image/${m[1]}`; base64Image = m[2]; }
    }

  } else {
    console.log(`Calling OpenRouter Dedicated Image API: ${selectedModel}...`);
    const input_references = [];
    if (urlsToFetch.length > 0) {
      for (const refUrl of urlsToFetch) {
        const fileId = extractFileId(refUrl);
        console.log(`Extracted file_id: "${fileId}" from: "${refUrl}"`);
        try {
          const { buffer, contentType } = await fetchImageById(fileId);
          const dataUrl = `data:${contentType};base64,${buffer.toString('base64')}`;
          input_references.push({
            type: "image_url",
            image_url: { url: dataUrl }
          });
        } catch (fetchErr) {
          console.warn(`[Warning] Skipping reference image "${fileId}" due to fetch error: ${fetchErr.message}`);
        }
      }
    }

    const payload = {
      model: selectedModel,
      prompt,
      ...(input_references.length > 0 ? { input_references } : {})
    };

    const orResponse = await axios.post(
      "https://openrouter.ai/api/v1/images",
      payload,
      {
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        timeout: 120000,
      }
    );

    const imageData = orResponse.data?.data?.[0];
    if (!imageData) {
      throw new Error(`No image data returned from OpenRouter API. Response: ${JSON.stringify(orResponse.data)}`);
    }

    base64Image = imageData.b64_json || null;
    const imgUrl = imageData.url;

    if (!base64Image && imgUrl) {
      const download = await downloadImage(imgUrl);
      base64Image = download.base64;
      mimeType = download.contentType;
    }
  }

  if (!base64Image) {
    throw new Error("Failed to extract or download image.");
  }

  return { base64Image, mimeType };
}
