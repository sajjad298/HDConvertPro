
const express = require("express");
const multer = require("multer");
const ffmpeg = require("ffmpeg-static");
const ffprobe = require("ffprobe-static");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { spawn } = require("child_process");

const app = express();
const PORT = process.env.PORT || 3000;

const ROOT = __dirname;
const UPLOAD_DIR = path.join(ROOT, "uploads");
const OUTPUT_DIR = path.join(ROOT, "converted");
const PUBLIC_DIR = path.join(ROOT, "public");

[UPLOAD_DIR, OUTPUT_DIR, PUBLIC_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
});

app.use(express.json());
app.use(express.static(PUBLIC_DIR));

const jobs = {};
let activeConversion = null;

const ALLOWED_INPUTS = [
    ".mp4", ".3gp", ".mkv", ".avi", ".mov",
    ".webm", ".wmv", ".flv", ".mpeg", ".mpg", ".m4v"
];

const FORMATS = ["mp4", "3gp", "avi"];

const QUALITIES = {
    "144p": 144,
    "176x144": 144,
    "240p": 240,
    "360p": 360,
    "480p": 480,
    "720p": 720,
    "1080p": 1080
};

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, crypto.randomBytes(12).toString("hex") + ext);
    }
});

const upload = multer({
    storage,
    limits: {
        fileSize: 500 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();

        if (ALLOWED_INPUTS.includes(ext)) {
            return cb(null, true);
        }

        cb(new Error("Unsupported video format."));
    }
});

function runProbe(file) {
    return new Promise((resolve, reject) => {
        if (!ffprobe || !ffprobe.path || !fs.existsSync(ffprobe.path)) {
            return reject(new Error("FFprobe is not installed correctly."));
        }

        const args = [
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            file
        ];

        const proc = spawn(ffprobe.path, args);
        let output = "";
        let errorOutput = "";

        proc.stdout.on("data", data => {
            output += data.toString();
        });

        proc.stderr.on("data", data => {
            errorOutput += data.toString();
        });

        proc.on("error", reject);

        proc.on("close", code => {
            const duration = parseFloat(output.trim());

            if (code !== 0 || !Number.isFinite(duration) || duration <= 0) {
                return reject(
                    new Error(errorOutput.slice(-500) || "Could not read video duration.")
                );
            }

            resolve(duration);
        });
    });
}

function getVideoFilter(quality) {
    if (quality === "176x144") {
        return "scale=176:144:force_original_aspect_ratio=decrease,pad=176:144:(ow-iw)/2:(oh-ih)/2";
    }

    const height = QUALITIES[quality];

    return "scale=-2:" + height;
}

function getFFmpegArgs(job, outputPath) {
    const filter = getVideoFilter(job.quality);

    const args = [
        "-y",
        "-i", job.input,
        "-map", "0:v:0",
        "-map", "0:a?",
        "-vf", filter,
        "-pix_fmt", "yuv420p",
        "-threads", "2"
    ];

    if (job.outputFormat === "mp4") {
        args.push(
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-crf", "23",
            "-c:a", "aac",
            "-b:a", "128k",
            "-movflags", "+faststart",
            "-f", "mp4"
        );
    } else if (job.outputFormat === "3gp") {
        args.push(
            "-r", "25",
            "-c:v", "mpeg4",
            "-b:v", "400k",
            "-c:a", "aac",
            "-b:a", "64k",
            "-ar", "44100",
            "-ac", "2",
            "-f", "3gp"
        );
    } else if (job.outputFormat === "avi") {
        args.push(
            "-c:v", "mpeg4",
            "-q:v", "5",
            "-c:a", "libmp3lame",
            "-b:a", "128k",
            "-f", "avi"
        );
    }

    args.push(
        "-progress", "pipe:1",
        "-nostats",
        outputPath
    );

    return args;
}

// Home page
app.get("/", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

// Upload video
app.post("/api/upload", (req, res, next) => {
    upload.single("video")(req, res, err => {
        if (err) return next(err);

        if (!req.file) {
            return res.status(400).json({
                error: "Please select a video."
            });
        }

        const id = crypto.randomBytes(16).toString("hex");

        jobs[id] = {
            id: id,
            input: req.file.path,
            originalName: req.file.originalname,
            status: "uploaded",
            progress: 0,
            output: null,
            outputFormat: null,
            quality: null,
            error: null,
            createdAt: Date.now()
        };

        res.json({
            success: true,
            id: id,
            filename: req.file.originalname,
            size: req.file.size
        });
    });
});

// Start conversion
app.post("/api/convert/:id", async (req, res) => {
    const job = jobs[req.params.id];

    if (!job) {
        return res.status(404).json({
            error: "Video not found."
        });
    }

    if (job.status !== "uploaded") {
        return res.status(400).json({
            error: "This video has already been processed."
        });
    }

    if (activeConversion !== null) {
        return res.status(409).json({
            error: "Another conversion is already running. Please wait."
        });
    }

    const quality = String(req.body.quality || "720p");
    const outputFormat = String(req.body.format || "mp4").toLowerCase();

    if (!Object.prototype.hasOwnProperty.call(QUALITIES, quality)) {
        return res.status(400).json({
            error: "Invalid quality."
        });
    }

    if (!FORMATS.includes(outputFormat)) {
        return res.status(400).json({
            error: "Invalid output format."
        });
    }

    if (!ffmpeg || !fs.existsSync(ffmpeg)) {
        return res.status(500).json({
            error: "FFmpeg is not installed correctly."
        });
    }

    job.quality = quality;
    job.outputFormat = outputFormat;
    job.status = "processing";
    job.progress = 0;
    job.error = null;

    activeConversion = job.id;

    res.json({
        success: true,
        message: "Conversion started.",
        outputFormat: outputFormat
    });

    try {
        const duration = await runProbe(job.input);

        const outputName = job.id + "." + outputFormat;
        const outputPath = path.join(OUTPUT_DIR, outputName);
        const args = getFFmpegArgs(job, outputPath);

        const process = spawn(ffmpeg, args);
        let errorOutput = "";
        let finished = false;

        function finish(code, processError) {
            if (finished) return;
            finished = true;

            if (code === 0 && fs.existsSync(outputPath)) {
                job.status = "completed";
                job.progress = 100;
                job.output = outputPath;
                job.error = null;
            } else {
                job.status = "error";
                job.progress = 0;
                job.error = processError
                    ? processError.message
                    : (errorOutput.slice(-1000) || "Conversion failed.");

                if (fs.existsSync(outputPath)) {
                    try {
                        fs.unlinkSync(outputPath);
                    } catch (e) {}
                }
            }

            if (activeConversion === job.id) {
                activeConversion = null;
            }
        }

        process.stdout.on("data", data => {
            const lines = data.toString().split(/\r?\n/);

            lines.forEach(line => {
                if (line.startsWith("out_time_ms=")) {
                    const value = Number(line.split("=")[1]);

                    if (Number.isFinite(value) && duration > 0) {
                        job.progress = Math.min(
                            99,
                            Math.max(
                                0,
                                Math.floor(
                                    (value / (duration * 1000000)) * 100
                                )
                            )
                        );
                    }
                }
            });
        });

        process.stderr.on("data", data => {
            errorOutput += data.toString();

            if (errorOutput.length > 5000) {
                errorOutput = errorOutput.slice(-5000);
            }
        });

        process.on("error", err => {
            finish(-1, err);
        });

        process.on("close", code => {
            finish(code, null);
        });

    } catch (err) {
        job.status = "error";
        job.progress = 0;
        job.error = err.message;

        if (activeConversion === job.id) {
            activeConversion = null;
        }
    }
});

// Conversion status
app.get("/api/status/:id", (req, res) => {
    const job = jobs[req.params.id];

    if (!job) {
        return res.status(404).json({
            error: "Job not found."
        });
    }

    res.json({
        id: job.id,
        status: job.status,
        progress: job.progress,
        outputFormat: job.outputFormat,
        quality: job.quality,
        error: job.error
    });
});

// Download converted video
app.get("/api/download/:id", (req, res) => {
    const job = jobs[req.params.id];

    if (!job || job.status !== "completed" || !job.output) {
        return res.status(404).json({
            error: "Converted video is not ready."
        });
    }

    const extension = job.outputFormat || "mp4";

    res.download(
        job.output,
        "HDConvertPro." + extension
    );
});

// Delete temporary files
app.delete("/api/job/:id", (req, res) => {
    const job = jobs[req.params.id];

    if (!job) {
        return res.status(404).json({
            error: "Job not found."
        });
    }

    if (job.status === "processing") {
        return res.status(409).json({
            error: "Cannot delete while conversion is running."
        });
    }

    [job.input, job.output].forEach(file => {
        if (file && fs.existsSync(file)) {
            try {
                fs.unlinkSync(file);
            } catch (err) {
                console.error("File cleanup error:", err.message);
            }
        }
    });

    delete jobs[req.params.id];

    res.json({
        success: true
    });
});

// General error handler
app.use((err, req, res, next) => {
    console.error("Server error:", err.message);

    const status = err instanceof multer.MulterError ? 400 : 500;

    res.status(status).json({
        error: err.message || "Something went wrong."
    });
});

// Start server
app.listen(PORT, () => {
    console.log("--------------------------------");
    console.log("          HDConvert Pro");
    console.log("--------------------------------");
    console.log("Website: http://localhost:3000");
    console.log("Video engine: FFmpeg");
    console.log("Output formats: MP4, 3GP, AVI");
    console.log("Quality: 144p to 1080p");
    console.log("Maximum upload: 500 MB");
    console.log("One conversion at a time");
    console.log("--------------------------------");
});
