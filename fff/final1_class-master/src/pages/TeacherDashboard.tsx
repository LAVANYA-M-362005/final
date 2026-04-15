
import { useEffect, useMemo, useState, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useSpeechToText } from "@/hooks/useSpeechToText";
import { useWebRTC } from "@/hooks/useWebRTC";
import { Copy, Mic, MicOff, Video, VideoOff, PhoneOff } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useNavigate } from "react-router-dom";

interface Participant {
  id: string;
  user_id: string;
  name: string;
  attention: number;
  emotion: string;
  updated_at: string;
}

interface Props {
  meetingId: string;
}

const TeacherDashboard = ({ meetingId }: Props) => {
  const { toast } = useToast();
  const navigate = useNavigate();
  const { profile, user } = useAuth();

  const [meetingCode, setMeetingCode] = useState("");
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [isMicOn, setIsMicOn] = useState(true);
  const [isVideoOn, setIsVideoOn] = useState(true);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [startingMedia, setStartingMedia] = useState(false);

  const localVideoRef = useRef<HTMLVideoElement>(null);

  const { transcript, interimTranscript, startListening, stopListening } =
    useSpeechToText();

  // ✅ WebRTC
  const { remoteStreams } = useWebRTC(
    meetingId,
    user?.id || "",
    "teacher",
    localStream
  );

  // ✅ Get meeting code
  useEffect(() => {
    supabase
      .from("meetings")
      .select("code")
      .eq("id", meetingId)
      .single()
      .then(({ data }) => {
        if (data) setMeetingCode(data.code);
      });
  }, [meetingId]);

  // ✅ Camera + mic (FIXED)
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    const startMedia = async () => {
      setStartingMedia(true);
      setMediaError(null);
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        setLocalStream(s);

        // Respect existing UI toggles when restarting
        s.getAudioTracks().forEach((t) => (t.enabled = isMicOn));
        s.getVideoTracks().forEach((t) => (t.enabled = isVideoOn));

        if (localVideoRef.current) {
          localVideoRef.current.srcObject = s;
          const p = localVideoRef.current.play();
          if (p && typeof (p as Promise<void>).catch === "function") {
            (p as Promise<void>).catch(() => {
              /* ignore autoplay issues for local preview (muted) */
            });
          }
        }
      } catch (err: any) {
        const name = typeof err?.name === "string" ? err.name : "UnknownError";
        const desc =
          name === "NotAllowedError" || name === "PermissionDeniedError"
            ? "Permission denied for camera/microphone. Allow access in browser site settings, then click Retry."
            : name === "NotReadableError" || name === "TrackStartError"
              ? "Camera/microphone is busy (used by another app). Close other apps and click Retry."
              : name === "NotFoundError" || name === "DevicesNotFoundError"
                ? "No camera/microphone device found. Connect a device and click Retry."
                : "Could not access camera/microphone. Click Retry.";
        setMediaError(desc);
        toast({ title: "Media error", description: desc, variant: "destructive" });
        console.error(err);
      } finally {
        setStartingMedia(false);
      }
    };

    startMedia();

    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ✅ Participants realtime (SAFE)
  useEffect(() => {
    supabase
      .from("participants")
      .select("*")
      .eq("meeting_id", meetingId)
      .then(({ data }) => {
        if (data) setParticipants(data as Participant[]);
      });

    const channel = supabase
      .channel(`p-${meetingId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "participants",
          filter: `meeting_id=eq.${meetingId}`,
        },
        (payload) => {
          if (payload.eventType === "INSERT") {
            setParticipants((prev) => [...prev, payload.new as Participant]);
          } else if (payload.eventType === "UPDATE") {
            setParticipants((prev) =>
              prev.map((p) =>
                p.id === (payload.new as any).id
                  ? { ...p, ...(payload.new as Participant) }
                  : p
              )
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [meetingId]);

  const participantsByUserId = useMemo(() => {
    const map = new Map<string, Participant>();
    participants.forEach((p) => map.set(p.user_id, p));
    return map;
  }, [participants]);

  const connectedStudents = useMemo(() => {
    const out: { userId: string; stream: MediaStream; participant?: Participant }[] = [];
    remoteStreams.forEach((stream, userId) => {
      out.push({ userId, stream, participant: participantsByUserId.get(userId) });
    });
    return out;
  }, [remoteStreams, participantsByUserId]);

  const waitingStudents = useMemo(() => {
    // Students in DB but not yet connected (no stream)
    return participants.filter((p) => !remoteStreams.has(p.user_id));
  }, [participants, remoteStreams]);

  // Controls
  const toggleMic = () => {
    if (!localStream) return;
    localStream.getAudioTracks().forEach((t) => (t.enabled = !t.enabled));
    setIsMicOn(!isMicOn);
    isMicOn ? stopListening() : startListening();
  };

  const toggleVideo = () => {
    if (!localStream) return;
    localStream.getVideoTracks().forEach((t) => (t.enabled = !t.enabled));
    setIsVideoOn(!isVideoOn);
  };

  const endMeeting = async () => {
    await supabase
      .from("meetings")
      .update({ is_active: false } as any)
      .eq("id", meetingId);

    localStream?.getTracks().forEach((t) => t.stop());
    navigate("/");
  };

  const copyCode = () => {
    navigator.clipboard.writeText(meetingCode);
    toast({ title: "Copied!", description: meetingCode });
  };

  useEffect(() => {
    startListening();
    return () => stopListening();
  }, []);

  if (profile?.role !== "teacher") {
    return <p>Unauthorized</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-between">
        <div>
          <h1>Teacher Dashboard</h1>
          <p>Code: {meetingCode}</p>
          <button onClick={copyCode}>
            <Copy size={16} />
          </button>
        </div>

        <div className="flex gap-2">
          <button onClick={toggleMic}>
            {isMicOn ? <Mic /> : <MicOff />}
          </button>
          <button onClick={toggleVideo}>
            {isVideoOn ? <Video /> : <VideoOff />}
          </button>
          <button onClick={endMeeting}>
            <PhoneOff />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <video ref={localVideoRef} autoPlay muted playsInline className="w-full aspect-video object-cover bg-black rounded-lg border" />
          <p>You</p>
          {mediaError ? (
            <div className="mt-2 text-sm text-destructive">
              {mediaError}{" "}
              <button
                type="button"
                disabled={startingMedia}
                onClick={async () => {
                  setStartingMedia(true);
                  setMediaError(null);
                  try {
                    const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
                    // stop previous stream
                    localStream?.getTracks().forEach((t) => t.stop());
                    setLocalStream(s);
                    s.getAudioTracks().forEach((t) => (t.enabled = isMicOn));
                    s.getVideoTracks().forEach((t) => (t.enabled = isVideoOn));
                    if (localVideoRef.current) localVideoRef.current.srcObject = s;
                  } catch (err: any) {
                    const name = typeof err?.name === "string" ? err.name : "UnknownError";
                    const desc =
                      name === "NotAllowedError" || name === "PermissionDeniedError"
                        ? "Permission denied for camera/microphone. Allow access in browser site settings, then click Retry."
                        : name === "NotReadableError" || name === "TrackStartError"
                          ? "Camera/microphone is busy (used by another app). Close other apps and click Retry."
                          : "Could not access camera/microphone. Click Retry.";
                    setMediaError(desc);
                    toast({ title: "Media error", description: desc, variant: "destructive" });
                    console.error(err);
                  } finally {
                    setStartingMedia(false);
                  }
                }}
                className="ml-2 underline disabled:opacity-50"
              >
                {startingMedia ? "Starting..." : "Retry"}
              </button>
            </div>
          ) : null}
        </div>

        <div className="col-span-1">
          <div className="text-sm text-muted-foreground mb-2">
            Students connected: <span className="font-medium text-foreground">{connectedStudents.length}</span>
            {waitingStudents.length > 0 ? (
              <span className="ml-2">• waiting: {waitingStudents.length}</span>
            ) : null}
          </div>
          {connectedStudents.length === 0 ? (
            <p>Waiting for students to join...</p>
          ) : null}
        </div>
      </div>

      {/* Students grid */}
      {connectedStudents.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {connectedStudents.map(({ userId, stream, participant }) => (
            <StudentTile key={userId} stream={stream} name={participant?.name || "Student"} />
          ))}
        </div>
      ) : null}
    </div>
  );
};

function StudentTile({ stream, name }: { stream: MediaStream; name: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream;
      const p = ref.current.play();
      if (p && typeof (p as Promise<void>).catch === "function") {
        (p as Promise<void>)
          .then(() => setBlocked(false))
          .catch(() => setBlocked(true));
      }
    }
  }, [stream]);

  return (
    <div className="bg-card border rounded-xl overflow-hidden">
      <div className="relative">
        <video ref={ref} autoPlay playsInline className="w-full aspect-video object-cover bg-black" />
        {blocked ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <button
              onClick={async () => {
                if (!ref.current) return;
                try {
                  await ref.current.play();
                  setBlocked(false);
                } catch {
                  setBlocked(true);
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium"
            >
              Click to start
            </button>
          </div>
        ) : null}
      </div>
      <div className="p-2 text-center text-sm text-muted-foreground">{name}</div>
    </div>
  );
}

export default TeacherDashboard;

