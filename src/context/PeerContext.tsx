import React, { createContext, useContext, useEffect, useState } from "react";
import { Peer, DataConnection } from "peerjs";
import { useGame } from "./GameContext";
import { toast } from "sonner";
import { GameState } from "../types/game";
import { useSound } from "./SoundContext";

interface PeerContextType {
  peer: Peer | null;
  connections: Record<string, DataConnection>;
  hostId: string | null;
  isHost: boolean;
  isConnecting: boolean;
  hostGame: (username: string) => void;
  joinGame: (hostId: string, username: string) => void;
  sendGameState: (state: GameState) => void;
  sendToHost: (data: any) => void;
}

const PeerContext = createContext<PeerContextType | undefined>(undefined);

export const PeerProvider = ({ children }: { children: React.ReactNode }) => {
  const { playSound } = useSound();
  
  const [peer, setPeer] = useState<Peer | null>(null);
  const [connections, setConnections] = useState<Record<string, DataConnection>>({});
  const [hostId, setHostId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const { gameState, setGameState, addPlayer, removePlayer, submitMrWhiteGuess, submitVote, submitDescription } = useGame();

  useEffect(() => {
    const newPeer = new Peer();
    
    newPeer.on("open", (id) => {
      console.log("My peer ID is:", id);
      setPeer(newPeer);
    });

    newPeer.on("error", (error) => {
      console.error("Peer error:", error);
      toast.error("Connection error occurred");
    });

    //HOST CONNECTION EVENTS
    newPeer.on("connection", (conn) => {
      console.log("Incoming connection from:", conn.peer);

      // Monitor ICE connection state - [unexpected disconnect handling]
      const pc = conn.peerConnection;
      if (pc) {
        pc.oniceconnectionstatechange = () => {
          console.log("ICE state:", pc.iceConnectionState);
          if (["disconnected", "failed"].includes(pc.iceConnectionState)) {
            console.log("ICE disconnect detected");
            removePlayer(conn.peer);
            conn.close();
          }
        };
      }
      
      conn.on("open", () => {
        setConnections(prev => {
          const existing = prev[conn.peer];
          if (existing && existing !== conn) {
            try { existing.close(); } catch (_) {}
          }
          return { ...prev, [conn.peer]: conn };
        });

        if (gameState) {
          conn.send({ type: "GAME_STATE", state: gameState });
        }
      });

      conn.on("close", () => {
        console.log("Connection closed with:", conn.peer);

        setConnections(prev => {
          const newConnections = { ...prev };
          const wasActiveConnection = newConnections[conn.peer] === conn;
          delete newConnections[conn.peer];
          if (wasActiveConnection) {
            removePlayer(conn.peer);
            toast.error(`${gameState.players.find(p => p.id === conn.peer)?.name || 'A player'} disconnected`);
          }
          return newConnections;
        });
      });

      conn.on("data", (data: any) => {
        console.debug("Received data:", data);
        switch (data.type) {
          case "JOIN_GAME":
            console.log("New player joining:", data.username);
            playSound("/sounds/player-joined.mp3");
            addPlayer(data.username, conn.peer);
            conn.send({ type: "GAME_STATE", state: gameState });
            break;
          case "GAME_STATE":
            console.debug("Received game state:", data.state);
            setGameState(data.state);
            break;
          case "SUBMIT_VOTE":
            console.debug("Received vote:", data);
            submitVote(data.voterId, data.targetId);
            break;
          case "SUBMIT_DESCRIPTION":
            console.debug("Received description:", data);
            submitDescription(data.playerId, data.description);
            break;
          case "MR_WHITE_GUESS":
            console.debug("Received Mr. White guess:", data);
            submitMrWhiteGuess(data.guess);
            break;
          default:
            console.log("Unknown data type:", data.type);
        }
      });
    });

    //Cleanup on host disconnect
    const cleanupHost = () => {
      if (!newPeer.disconnected) {
        console.log("Disconnecting peer");
        newPeer.destroy();
      }
      window.removeEventListener('beforeunload', cleanupHost);
    };
    window.addEventListener('beforeunload', cleanupHost);

    return () => {
      newPeer.destroy();
    };
  }, []);

  const hostGame = (username: string) => {
    if (!peer) return;
    console.log("Hosting game with peer ID:", peer.id);
    setIsHost(true);
    setHostId(peer.id);
    addPlayer(username, peer.id);
    toast.success(`Game hosted! Share this ID with players: ${peer.id}`);
  };

  const joinGame = (gameIdToJoin: string, username: string) => {
    if (!peer) {
      toast.error("Still connecting to game network. Please wait a moment and try again.");
      return;
    }
    if (hostId) {
      toast.error("You are already in a game.");
      return;
    }
    if (isConnecting) {
      toast.error("Connection in progress. Please wait.");
      return;
    }

    setIsConnecting(true);
    const conn = peer.connect(gameIdToJoin);
    console.log("Joining game with peer ID:", peer.id);

    const cleanupClient = () => {
      setIsConnecting(false);
      if (!peer.disconnected) {
        console.log("Disconnecting peer");
        peer.destroy();
      }
      window.removeEventListener('beforeunload', cleanupClient);
    };
    window.addEventListener('beforeunload', cleanupClient);
    
    //Client connection events
    conn.on("open", () => {
      setIsConnecting(false);
      setConnections(prev => ({ ...prev, [gameIdToJoin]: conn }));
      setHostId(gameIdToJoin);
      conn.send({ type: "JOIN_GAME", username });
      toast.success("Connected to game!");
    });

    conn.on("error", () => {
      setIsConnecting(false);
      toast.error("Could not connect to game. Check the game ID and try again.");
    });

    conn.on("data", (data: any) => {
      console.debug("Received data in connection:", data);
      if (data.type === "GAME_STATE") {
        console.debug("Setting received game state:", data.state);
        setGameState(data.state);
      }
    });

    conn.on("close", () => {
      setIsConnecting(false);
      console.log("Connection closed with host");
      setConnections(prev => {
        const newConnections = { ...prev };
        delete newConnections[gameIdToJoin];
        return newConnections;
      });
      setHostId(null);
      setIsHost(false);
      toast.error("Host closed connection");
    });
  };

  const sendGameState = (state: GameState) => {
    console.debug("Sending game state to all connections:", state);
    Object.values(connections).forEach(conn => {
      conn.send({ type: "GAME_STATE", state });
    });
  };

  const sendToHost = (data: any) => {
    if (!hostId || !connections[hostId]) {
      console.error("No connection to host");
      return;
    }
    console.log("Sending data to host:", data);
    connections[hostId].send(data);
  };

  useEffect(() => {
    if (isHost && Object.keys(connections).length > 0) {
      console.log("Host sending updated game state to all connections");
      sendGameState(gameState);
    }
  }, [gameState, isHost, connections]);

  return (
    <PeerContext.Provider
      value={{
        peer,
        connections,
        hostId,
        isHost,
        isConnecting,
        hostGame,
        joinGame,
        sendGameState,
        sendToHost,
      }}
    >
      {children}
    </PeerContext.Provider>
  );
};

export const usePeer = () => {
  const context = useContext(PeerContext);
  if (!context) {
    throw new Error("usePeer must be used within a PeerProvider");
  }
  return context;
};