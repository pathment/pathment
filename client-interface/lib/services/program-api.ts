// API Service for Program Management

import { apiClient } from './api-client';
import type { Program } from '../types';

export interface ProgramFilters {
  search?: string;
  status?: string;
  type?: string;
  tags?: string | string[];
  sortBy?: 'createdAt' | 'name' | 'startDate';
  sortOrder?: 'ASC' | 'DESC';
  page?: number;
  limit?: number;
}

export interface ProgramListResponse {
  success: boolean;
  message: string;
  statusCode: number;
  data: Program[];
  pagination: {
    page: number;
    limit: number;
    totalPages: number;
    totalItems: number;
    total?: number; // server may return total instead of totalItems
  };
}

// Program API
export const programsApi = {
  // Create program
  create: async (data: any) => {
    const response = await apiClient.post<any>('/programs', data);
    return response.data;
  },

  // Get all programs
  getAll: async (filters?: ProgramFilters): Promise<ProgramListResponse> => {
    const response = await apiClient.get<ProgramListResponse>('/programs', { params: filters });
    return response;
  },

  // Get program by ID
  getById: async (id: string) => {
    const response = await apiClient.get<any>(`/programs/${id}`);
    return response.data;
  },

  // Update program
  update: async (id: string, data: any) => {
    const response = await apiClient.put<any>(`/programs/${id}`, data);
    return response.data;
  },

  // Add or replace the picture; the caller needs `canEditPicture`
  uploadPicture: async (id: string, image: Blob): Promise<string> => {
    const body = new FormData();
    body.append('file', image, 'program-picture.jpg');
    const response = await apiClient.post<{ data: { pictureUrl: string } }>(`/programs/${id}/picture`, body);
    return response.data.pictureUrl;
  },

  removePicture: async (id: string): Promise<void> => {
    await apiClient.delete(`/programs/${id}/picture`);
  },

  // Delete program
  delete: async (id: string) => {
    const response = await apiClient.delete(`/programs/${id}`);
    return response.data;
  },

  // Get program stats
  getStats: async (id: string) => {
    const response = await apiClient.get<any>(`/programs/${id}/stats`);
    return response.data;
  },

  // Clone program
  clone: async (id: string, data: any) => {
    const response = await apiClient.post<any>(`/programs/${id}/clone`, data);
    return response.data;
  },
};

// Level API
// Combined API export
export const programManagementApi = {
  programs: programsApi,
};

export default programManagementApi;
