
const videoInput = document.getElementById("videoInput");
const dropArea = document.getElementById("dropArea");
const browseBtn = document.getElementById("browseBtn");
const removeBtn = document.getElementById("removeBtn");
const convertBtn = document.getElementById("convertBtn");

const fileInfo = document.getElementById("fileInfo");
const fileName = document.getElementById("fileName");
const fileSize = document.getElementById("fileSize");
const previewArea = document.getElementById("previewArea");
const videoPreview = document.getElementById("videoPreview");

const format = document.getElementById("format");
const quality = document.getElementById("quality");

const progressArea = document.getElementById("progressArea");
const progressTitle = document.getElementById("progressTitle");
const progressPercent = document.getElementById("progressPercent");
const progressFill = document.getElementById("progressFill");
const progressMessage = document.getElementById("progressMessage");

const downloadBtn = document.getElementById("downloadBtn");
const message = document.getElementById("message");

let selectedFile = null;
let currentJobId = null;
let previewURL = null;
let pollTimer = null;
let busy = false;

function showMessage(text) {
    message.textContent = text;
}

function formatSize(bytes) {
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

function stopPolling() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
}

function resetProgress() {
    progressArea.classList.add("hidden");
    downloadBtn.classList.add("hidden");
    progressFill.style.width = "0%";
    progressPercent.textContent = "0%";
}

function clearPreview() {
    videoPreview.pause();
    videoPreview.removeAttribute("src");
    videoPreview.load();

    if (previewURL) {
        URL.revokeObjectURL(previewURL);
        previewURL = null;
    }

    previewArea.classList.add("hidden");
}

async function deleteCurrentJob() {
    if (!currentJobId) return;

    try {
        await fetch("/api/job/" + currentJobId, {
            method: "DELETE"
        });
    } catch (error) {
        console.log("Cleanup error:", error);
    }

    currentJobId = null;
}

function setFile(file) {
    if (!file) return;

    const allowed = /\.(mp4|3gp|mkv|avi|mov|webm|wmv|flv|mpeg|mpg|m4v)$/i;

    if (!allowed.test(file.name)) {
        showMessage("Please select a supported video file.");
        return;
    }

    if (file.size > 500 * 1024 * 1024) {
        showMessage("Maximum file size is 500 MB.");
        return;
    }

    if (busy) return;

    stopPolling();
    selectedFile = file;
    currentJobId = null;

    clearPreview();
    resetProgress();
    showMessage("");

    fileName.textContent = file.name;
    fileSize.textContent = formatSize(file.size);

    fileInfo.classList.remove("hidden");
    previewArea.classList.remove("hidden");

    previewURL = URL.createObjectURL(file);
    videoPreview.src = previewURL;

    convertBtn.disabled = false;
    convertBtn.textContent = "Convert Video";
}

browseBtn.addEventListener("click", function () {
    videoInput.click();
});

dropArea.addEventListener("click", function (event) {
    if (event.target.closest("button")) return;
    if (busy) return;
    videoInput.click();
});

videoInput.addEventListener("change", function () {
    if (videoInput.files.length > 0) {
        setFile(videoInput.files[0]);
    }
});

dropArea.addEventListener("dragover", function (event) {
    event.preventDefault();
    dropArea.classList.add("dragover");
});

dropArea.addEventListener("dragleave", function () {
    dropArea.classList.remove("dragover");
});

dropArea.addEventListener("drop", function (event) {
    event.preventDefault();
    dropArea.classList.remove("dragover");

    if (event.dataTransfer.files.length > 0) {
        setFile(event.dataTransfer.files[0]);
    }
});

removeBtn.addEventListener("click", async function () {
    if (busy) return;

    stopPolling();
    await deleteCurrentJob();

    selectedFile = null;
    videoInput.value = "";

    fileInfo.classList.add("hidden");
    clearPreview();
    resetProgress();

    convertBtn.disabled = true;
    convertBtn.textContent = "Convert Video";

    showMessage("");
});

async function uploadVideo() {
    const formData = new FormData();
    formData.append("video", selectedFile);

    const response = await fetch("/api/upload", {
        method: "POST",
        body: formData
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Video upload failed.");
    }

    if (!data.id) {
        throw new Error("Server did not return a video ID.");
    }

    return data.id;
}

async function startConversion() {
    const response = await fetch("/api/convert/" + currentJobId, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            quality: quality.value,
            format: format.value
        })
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Could not start conversion.");
    }
}

async function checkStatus() {
    if (!currentJobId) return;

    try {
        const response = await fetch("/api/status/" + currentJobId);
        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Could not check conversion.");
        }

        const percent = Math.max(0, Math.min(100, data.progress || 0));

        progressFill.style.width = percent + "%";
        progressPercent.textContent = percent + "%";

        if (data.status === "completed") {
            stopPolling();

            progressFill.style.width = "100%";
            progressPercent.textContent = "100%";
            progressTitle.textContent = "Conversion completed!";

            const outputFormat =
                String(data.outputFormat || format.value || "mp4").toUpperCase();

            progressMessage.textContent =
                "Your " + outputFormat + " video is ready.";

            downloadBtn.href = "/api/download/" + currentJobId;
            downloadBtn.classList.remove("hidden");

            convertBtn.disabled = false;
            convertBtn.textContent = "Convert Another Video";

            busy = false;
        }

        if (data.status === "error") {
            stopPolling();

            progressTitle.textContent = "Conversion failed";
            showMessage(data.error || "Something went wrong.");

            convertBtn.disabled = false;
            convertBtn.textContent = "Try Again";

            busy = false;
        }

    } catch (error) {
        stopPolling();

        showMessage(error.message);
        convertBtn.disabled = false;
        convertBtn.textContent = "Try Again";

        busy = false;
    }
}

convertBtn.addEventListener("click", async function () {
    if (!selectedFile || busy) return;

    busy = true;
    convertBtn.disabled = true;
    removeBtn.disabled = true;

    stopPolling();
    downloadBtn.classList.add("hidden");

    progressArea.classList.remove("hidden");
    progressTitle.textContent = "Uploading video...";
    progressMessage.textContent = "Please wait while your video uploads.";

    progressFill.style.width = "0%";
    progressPercent.textContent = "0%";

    showMessage("");

    try {
        await deleteCurrentJob();

        currentJobId = await uploadVideo();

        progressTitle.textContent = "Starting conversion...";
        progressMessage.textContent =
            "Output: " + format.value.toUpperCase() +
            " | Quality: " + quality.value;

        await startConversion();

        progressTitle.textContent = "Converting your video...";
        progressMessage.textContent =
            "Please wait. Conversion is running on your computer.";

        await checkStatus();

        if (busy) {
            pollTimer = setInterval(checkStatus, 1000);
        }

    } catch (error) {
        stopPolling();

        progressTitle.textContent = "Something went wrong";
        showMessage(error.message);

        convertBtn.disabled = false;
        convertBtn.textContent = "Try Again";

        busy = false;
    } finally {
        removeBtn.disabled = false;
    }
});

window.addEventListener("beforeunload", function () {
    stopPolling();
});
