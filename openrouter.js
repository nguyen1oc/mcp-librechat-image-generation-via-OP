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

export async function generateImageOnOpenRouter({ prompt, selectedModel, urlsToFetch, fetchImageById, extractFileId, apiKey, aspect_ratio }) {
  const useChatCompletions = selectedModel.includes("gemini");
  let base64Image = null;
  let mimeType = "image/png";

  // If aspect_ratio is provided, make sure we instruct the chat model about it in the prompt text
  let finalPrompt = prompt;
  if (aspect_ratio) {
    finalPrompt = `${prompt} (Aspect ratio: ${aspect_ratio})`;
  }

  if (useChatCompletions) {
    console.log(`Calling OpenRouter Chat Completions (Modalities) API: ${selectedModel}...`);
    let messages = [];
    if (urlsToFetch.length > 0) {
      const content = [{ type: "text", text: finalPrompt }];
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
      messages = [{ role: "user", content: content.length > 1 ? content : finalPrompt }];
    } else {
      messages = [{ role: "user", content: finalPrompt }];
    }

    const orResponse = await axios.post(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        model: selectedModel,
        messages,
        modalities: ["image", "text"],
        ...(aspect_ratio ? { image_config: { aspect_ratio } } : {})
      },
      {
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        timeout: 120000,
      }
    );

    const message = orResponse.data?.choices?.[0]?.message;
    if (!message) throw new Error("No choices returned from OpenRouter API.");
    console.log(`OpenRouter response keys: images=${message.images?.length ?? 0}, contentType=${typeof message.content}${Array.isArray(message.content) ? `[${message.content.length}]` : ''}`);

    // 1. Try message.images[] first (some OpenRouter models return images here)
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
          if (m) { mimeType = m[1]; base64Image = m[2]; console.log(`Extracted image from message.images[] (${mimeType})`); }
        } else if (decodedUrl.startsWith("http://") || decodedUrl.startsWith("https://")) {
          const download = await downloadImage(decodedUrl);
          base64Image = download.base64;
          mimeType = download.contentType;
          console.log(`Downloaded image from message.images[] URL (${mimeType})`);
        }
      }
    }

    // 2. Fallback: scan message.content (handles both string and array formats)
    if (!base64Image && message.content) {
      // Gemini often returns content as an array of parts
      const parts = Array.isArray(message.content)
        ? message.content
        : [{ type: 'text', text: message.content }];

      for (const part of parts) {
        // Part is an image_url type
        if (part.type === 'image_url' && part.image_url?.url) {
          let decodedUrl = part.image_url.url;
          if (decodedUrl.startsWith("data%3A") || decodedUrl.includes("%3Bbase64%2C")) {
            decodedUrl = decodeURIComponent(decodedUrl);
          }
          if (decodedUrl.startsWith("data:")) {
            const m = decodedUrl.match(/^data:([^;]+);base64,(.+)$/);
            if (m) { mimeType = m[1]; base64Image = m[2]; console.log(`Extracted image from content[image_url] part (${mimeType})`); break; }
          } else if (decodedUrl.startsWith("http")) {
            const dl = await downloadImage(decodedUrl);
            base64Image = dl.base64;
            mimeType = dl.contentType;
            console.log(`Downloaded image from content[image_url] part URL (${mimeType})`);
            break;
          }
        }

        // Part is text — scan for embedded data URI
        if (part.text || typeof part === 'string') {
          let textToScan = typeof part === 'string' ? part : (part.text || '');
          if (textToScan.includes("data%3A") || textToScan.includes("%3Bbase64%2C")) {
            textToScan = decodeURIComponent(textToScan);
          }
          const m = textToScan.match(/data:image\/([^;]+);base64,([A-Za-z0-9+/=]+)/);
          if (m) { mimeType = `image/${m[1]}`; base64Image = m[2]; console.log(`Extracted image from embedded data URI in text (${mimeType})`); break; }
        }
      }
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
      ...(aspect_ratio ? { aspect_ratio } : {}),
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
