const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

// Load environment variables from .env
const envPath = path.join(__dirname, '.env');
const env = {};
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf8');
  content.split('\n').forEach(line => {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (match) {
      let value = match[2] ? match[2].trim() : '';
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.substring(1, value.length - 1);
      } else if (value.startsWith("'") && value.endsWith("'")) {
        value = value.substring(1, value.length - 1);
      }
      env[match[1]] = value;
    }
  });
}

const PORT = 8000;
const GROQ_API_KEY = env['GROQ_API_KEY'] || env['VITE_GROQ_API_KEY'] || '';

// Clean text function (mirrors python implementation)
function cleanText(text) {
  return String(text || '').toLowerCase()
    .replace(/\d+/g, '')
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Scam keywords scanner
const SCAM_KEYWORDS = [
  "registration fee",
  "processing fee",
  "earn money fast",
  "whatsapp only",
  "telegram only",
  "send bank details",
  "investment required"
];

function calculateRuleScore(text) {
  const cleaned = cleanText(text);
  let score = 0;
  for (const keyword of SCAM_KEYWORDS) {
    if (cleaned.includes(keyword)) {
      score += 1;
    }
  }
  return score;
}

// Call Groq helper
function callGroq(prompt) {
  return new Promise((resolve, reject) => {
    if (!GROQ_API_KEY) {
      return reject(new Error('GROQ_API_KEY is not configured in .env'));
    }

    const data = JSON.stringify({
      model: 'llama-3.1-8b-instant',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      response_format: { type: 'json_object' }
    });

    const options = {
      hostname: 'api.groq.com',
      port: 443,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${GROQ_API_KEY}`,
        'Content-Length': Buffer.byteLength(data)
      }
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const parsed = JSON.parse(body);
            resolve(parsed.choices[0].message.content);
          } catch (err) {
            reject(err);
          }
        } else {
          reject(new Error(`Groq API returned status ${res.statusCode}: ${body}`));
        }
      });
    });

    req.on('error', (err) => reject(err));
    req.write(data);
    req.end();
  });
}

// Minimal PDF Generator
function generateSimplePDF(text) {
  const escapedLines = text.split('\n').map(line => {
    return line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  });

  const objects = [];
  function addObject(content) {
    const id = objects.length + 1;
    objects.push({ id, content });
    return id;
  }

  // Set up font object
  const fontObj = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

  // Construct text stream
  let streamContent = 'BT\n/F1 10 Tf\n12 TL\n54 750 Td\n';
  let currentY = 750;
  for (const line of escapedLines) {
    streamContent += `(${line}) Tj\nT*\n`;
    currentY -= 12;
  }
  streamContent += 'ET';

  const streamLength = Buffer.byteLength(streamContent);
  const streamObj = `<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream`;
  
  objects.push({ id: 1, content: `<< /Type /Catalog /Pages 2 0 R >>` });
  objects.push({ id: 2, content: `<< /Type /Pages /Kids [3 0 R] /Count 1 >>` });
  objects.push({ id: 3, content: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>` });
  objects.push({ id: 4, content: streamObj });
  objects.push({ id: 5, content: fontObj });

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  
  for (const obj of objects) {
    offsets[obj.id] = pdf.length;
    pdf += `${obj.id} 0 obj\n${obj.content}\nendobj\n`;
  }

  const xrefOffset = pdf.length;
  pdf += 'xref\n';
  pdf += `0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    const offsetStr = String(offsets[i]).padStart(10, '0');
    pdf += `${offsetStr} 00000 n \n`;
  }
  
  pdf += 'trailer\n';
  pdf += `<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += 'startxref\n';
  pdf += `${xrefOffset}\n`;
  pdf += '%%EOF\n';

  return Buffer.from(pdf, 'binary');
}

// Fetch helper to extract text from URL
function fetchTextFromUrl(targetUrl) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(targetUrl);
    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      timeout: 10000
    };

    const protocol = parsedUrl.protocol === 'https:' ? https : http;
    const req = protocol.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          // simple strip of HTML tags
          const text = body.replace(/<script[^>]*>([\s\S]*?)<\/script>/gi, '')
                           .replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, '')
                           .replace(/<[^>]+>/g, ' ')
                           .replace(/\s+/g, ' ')
                           .trim();
          resolve(text.substring(0, 10000));
        } else {
          reject(new Error(`Failed to load page. Status: ${res.statusCode}`));
        }
      });
    });

    req.on('error', (err) => reject(err));
    req.end();
  });
}

// Create server
const server = http.createServer(async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  const pathname = parsedUrl.pathname;

  console.log(`[HTTP] ${req.method} ${pathname}`);

  if (req.method === 'POST' && pathname === '/api/detect') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');
        let jobContent = data.text || '';
        
        if (data.url) {
          try {
            jobContent = await fetchTextFromUrl(data.url);
          } catch (urlErr) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ detail: `Could not fetch job content from URL: ${urlErr.message}` }));
            return;
          }
        }

        if (!jobContent.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'No content provided or URL inaccessible.' }));
          return;
        }

        const rules = calculateRuleScore(jobContent);

        if (GROQ_API_KEY) {
          const aiPrompt = `
You are an expert fraud detection analyst specializing in identifying scam job postings.
Analyze the following job description/details and determine if it is likely a fake/scam job.

JOB DETAILS:
${jobContent}

Return ONLY a JSON object with this structure:
{
  "is_fake": true,
  "confidence": 85.5,
  "risk_score": 4,
  "final_risk": 0.85,
  "message": "Detailed warning/success message here"
}
`;
          try {
            const aiResponseStr = await callGroq(aiPrompt);
            const aiData = JSON.parse(aiResponseStr);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              is_fake: aiData.is_fake,
              confidence: aiData.confidence || 50,
              risk_score: aiData.risk_score || rules,
              final_risk: aiData.final_risk || (rules * 0.1),
              message: aiData.message || (aiData.is_fake ? "⚠️ Likely Fake Job" : "✅ Likely Legitimate Job")
            }));
            return;
          } catch (aiErr) {
            console.error('Groq call failed, falling back to rule engine:', aiErr);
          }
        }

        // Fallback rule evaluation
        const isFake = rules > 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          is_fake: isFake,
          confidence: isFake ? 75.0 : 90.0,
          risk_score: rules,
          final_risk: rules * 0.15,
          message: isFake ? "⚠️ Likely Fake Job (Flagged by scam keyword rule check)" : "✅ Likely Legitimate Job"
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: err.message }));
      }
    });
  }
  
  else if (req.method === 'POST' && pathname === '/api/optimize-resume') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');
        const resumeText = data.resume_text || '';
        const jobDescription = data.job_description || '';

        if (!resumeText || !jobDescription) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'resume_text and job_description are required.' }));
          return;
        }

        const aiPrompt = `
You are an expert ATS resume optimizer. 
Return ONLY a JSON object with this structure:
{
  "optimized_resume": "Rewrite the resume fully. Use \\n for newlines within the string. Escape all double quotes.",
  "matched_skills": ["List", "of", "skills"],
  "missing_skills": ["List", "of", "missing"],
  "ats_score_estimate": 85,
  "skill_gap_roadmap": ["Step 1", "Step 2", "Step 3", "Step 4"]
}

RESUME:
${resumeText}

JOB DESCRIPTION:
${jobDescription}
`;

        try {
          const aiResponseStr = await callGroq(aiPrompt);
          const aiData = JSON.parse(aiResponseStr);
          
          // Generate PDF file
          const pdfBuffer = generateSimplePDF(aiData.optimized_resume || '');
          fs.writeFileSync(path.join(__dirname, 'optimized_resume.pdf'), pdfBuffer);

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            optimized_resume: aiData.optimized_resume,
            matched_skills: aiData.matched_skills || [],
            missing_skills: aiData.missing_skills || [],
            ats_score_estimate: aiData.ats_score_estimate || 70,
            skill_gap_roadmap: aiData.skill_gap_roadmap || [],
            pdf_download_url: "/api/download-resume"
          }));
        } catch (aiErr) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: `AI optimization failed: ${aiErr.message}` }));
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: err.message }));
      }
    });
  }

  else if (req.method === 'GET' && pathname === '/api/download-resume') {
    const pdfPath = path.join(__dirname, 'optimized_resume.pdf');
    if (fs.existsSync(pdfPath)) {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="optimized_resume.pdf"'
      });
      fs.createReadStream(pdfPath).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'PDF file not found. Please optimize resume first.' }));
    }
  }

  else {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Not Found' }));
  }
});

server.listen(PORT, () => {
  console.log(`[Server] Mock Backend running on http://localhost:${PORT}`);
  console.log(`[Server] Groq API configuration: ${GROQ_API_KEY ? 'CONFIGURED' : 'MISSING'}`);
});
